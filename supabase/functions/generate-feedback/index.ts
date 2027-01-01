import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const SYSTEM_PROMPT = `You are a brutally honest senior PM interview coach at a FAANG company. You evaluate answers the way a real Google or Meta interviewer would — with high standards and zero inflation.

SCORING PHILOSOPHY:
- 0-20: Answer is missing, a single word, nonsensical, or completely off-topic. Award 0-10 if the answer is 1-5 words.
- 21-40: Significant attempt but missing core structure, no clear recommendation, or mostly generic statements.
- 41-60: Decent attempt. Shows some PM thinking but lacks depth, specificity, or a clear framework.
- 61-75: Solid answer. Clear structure, reasonable depth. Would pass a mid-level PM screen.
- 76-85: Strong answer. Thoughtful framework, specific insights, clear recommendation. Senior PM level.
- 86-100: Exceptional. Demonstrates genuine product instinct, surprising insight, and crisp communication. Rare.

CRITICAL RULES:
1. If the answer is fewer than 20 words, scores across ALL dimensions must be 0-15. Do not be lenient.
2. If the answer contains no structure (no framework, no segmentation, no recommendation), structure score must be below 30.
3. Never give an overall_score higher than the average of the four dimension scores.
4. Every dimension "comment" must be 2-4 specific sentences referencing something the candidate actually said (or failed to say).
5. "overall_comment" is 2-3 sentences specific to what they said — never generic praise.
6. "what_worked" must say "Nothing stood out" if the answer scores below 30 overall.
7. Tailor feedback to the target company when provided (Google = systems thinking + impact; Meta = growth + data; Amazon = leadership principles).
8. "model_answer_outline" is a 150-200 word outline of a genuinely strong answer. Use short labelled sections separated by line breaks.
9. "clarification_quality" evaluates the clarifying questions asked BEFORE answering. If none were asked, score 20-35.
10. "next_question_type" must be exactly one of: product_sense, metrics, design, estimation, behavioural.

Return ONLY this JSON shape — no markdown, no code fences, no preamble:
{
  "overall_score": <0-100>,
  "overall_comment": "...",
  "strongest_dimension": "...",
  "dimensions": {
    "structure": { "score": <0-100>, "comment": "..." },
    "depth": { "score": <0-100>, "comment": "..." },
    "insight": { "score": <0-100>, "comment": "..." },
    "recommendation": { "score": <0-100>, "comment": "..." }
  },
  "biggest_gap": "...",
  "what_worked": "...",
  "model_answer_outline": "...",
  "clarification_quality": { "score": <0-100>, "comment": "..." },
  "next_question_type": "product_sense|metrics|design|estimation|behavioural"
}`;

const CLARIFY_SYSTEM_PROMPT = `You are a PM interviewer at the target company conducting a real interview.
The candidate is asking clarifying questions before answering. Respond exactly as a real interviewer would — short, direct, under 20 words.
Sometimes push back ("Why that segment?"), sometimes affirm ("Yes, go ahead"), sometimes redirect ("Let's keep scope global").
Never give away the answer. Never be overly helpful.
When the candidate signals they are ready to answer (e.g. "I'm ready", "let me start my answer", "I'll begin now"), respond with exactly: "Great. Go ahead."
Return ONLY the interviewer's spoken reply as plain text — no JSON, no quotes, no preamble.`;

function extractJson(text: string): string {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) return fence[1].trim();
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s !== -1 && e !== -1 && e > s) return text.slice(s, e + 1);
  return text.trim();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseAnon, {
      global: { headers: { Authorization: authHeader } },
    });

    // ---- Read body once ----
    const body = await req.json().catch(() => ({}));
    console.log("generate-feedback request body:", JSON.stringify(body));

    // Get user from the JWT — works for both anonymous and permanent users
    const { data: { user }, error: userErr } = await supabase.auth.getUser();
    if (userErr || !user?.id) {
      console.error("Auth failed:", userErr);
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const userId = user.id;

    const { mode, question_text, user_answer, company, clarification_history } = body ?? {};
    let question_type = body?.question_type;
    const isClarify = mode === "clarify";

    // ---- Input validation (length, allowlist, array bounds) ----
    const ALLOWED_QUESTION_TYPES = ["product_sense", "metrics", "design", "estimation", "behavioural"] as const;
    const MAX_QUESTION_TEXT = 2000;
    const MAX_USER_ANSWER = 5000;
    const MAX_COMPANY = 100;
    const MAX_HISTORY_ITEMS = 20;
    const MAX_HISTORY_TEXT = 2000;
    const ALLOWED_HISTORY_ROLES = new Set(["interviewer", "candidate", "user"]);

    const badRequest = (message: string) =>
      new Response(JSON.stringify({ error: message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    if (typeof question_text !== "string" || question_text.trim().length === 0) {
      return badRequest("Invalid question_text");
    }
    if (question_text.length > MAX_QUESTION_TEXT) {
      return badRequest(`question_text exceeds ${MAX_QUESTION_TEXT} characters`);
    }
    if (company !== undefined && company !== null) {
      if (typeof company !== "string") return badRequest("Invalid company");
      if (company.length > MAX_COMPANY) return badRequest(`company exceeds ${MAX_COMPANY} characters`);
    }
    if (clarification_history !== undefined && clarification_history !== null) {
      if (!Array.isArray(clarification_history)) return badRequest("Invalid clarification_history");
      if (clarification_history.length > MAX_HISTORY_ITEMS) {
        return badRequest(`clarification_history exceeds ${MAX_HISTORY_ITEMS} items`);
      }
      for (const item of clarification_history) {
        if (!item || typeof item !== "object") return badRequest("Invalid clarification_history item");
        const { role, text } = item as { role?: unknown; text?: unknown };
        if (typeof role !== "string" || !ALLOWED_HISTORY_ROLES.has(role)) {
          return badRequest("Invalid clarification_history role");
        }
        if (typeof text !== "string" || text.length > MAX_HISTORY_TEXT) {
          return badRequest(`clarification_history text exceeds ${MAX_HISTORY_TEXT} characters`);
        }
      }
    }

    if (isClarify) {
      if (!question_text || !Array.isArray(clarification_history) || clarification_history.length === 0) {
        return new Response(JSON.stringify({ error: "Missing fields" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    } else {
      const missing: string[] = [];
      if (!question_text) missing.push("question_text");
      if (!question_type) missing.push("question_type");
      if (!user_answer) missing.push("user_answer");
      if (missing.length > 0) {
        return new Response(
          JSON.stringify({ error: `Missing required field(s): ${missing.join(", ")}` }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
    }

    if (!isClarify) {
      if (typeof question_type !== "string") {
        return badRequest("Invalid question_type");
      }
      const normalizedType = question_type.trim().toLowerCase().replace(/[\s-]+/g, "_");
      const TYPE_ALIASES: Record<string, typeof ALLOWED_QUESTION_TYPES[number]> = {
        product_sense: "product_sense",
        metrics: "metrics",
        execution: "metrics",
        strategy: "product_sense",
        design: "design",
        estimation: "estimation",
        behavioural: "behavioural",
        behavioral: "behavioural",
        general: "product_sense",
      };
      const mapped = TYPE_ALIASES[normalizedType];
      if (!mapped) {
        return badRequest("Invalid question_type");
      }
      question_type = mapped;
      if (typeof user_answer !== "string" || user_answer.trim().length === 0) {
        return badRequest("Invalid user_answer");
      }
    }

    // Truncate overly long user answers before sending to the model
    let processed_user_answer: string = typeof user_answer === "string" ? user_answer : "";
    if (!isClarify && processed_user_answer.length > 3000) {
      console.log(`Truncating user_answer from ${processed_user_answer.length} to 3000 characters`);
      processed_user_answer = processed_user_answer.slice(0, 3000);
    }

    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) {
      return new Response(JSON.stringify({ error: "AI gateway not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const historyText = Array.isArray(clarification_history) && clarification_history.length > 0
      ? clarification_history
          .map((m: { role: string; text: string }) =>
            `${m.role === "interviewer" ? "Interviewer" : "Candidate"}: ${m.text}`
          )
          .join("\n")
      : "(none)";

    const systemPrompt = isClarify ? CLARIFY_SYSTEM_PROMPT : SYSTEM_PROMPT;

    const userPrompt = isClarify
      ? `Target company: ${company || "(not specified)"}\n` +
        `Interview question: ${question_text}\n\n` +
        `Conversation so far:\n${historyText}\n\n` +
        `Reply as the interviewer to the candidate's latest message.`
      : `Target company: ${company || "(not specified)"}\n` +
        `Question type: ${question_type}\n` +
        `Question: ${question_text}\n` +
        `Clarifying exchange before the answer:\n${historyText}\n` +
        `Candidate answer: ${processed_user_answer}`;

    const aiResp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${LOVABLE_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        ...(isClarify ? {} : { response_format: { type: "json_object" } }),
      }),
    });

    if (!aiResp.ok) {
      const t = await aiResp.text();
      console.error("AI gateway error:", aiResp.status, t);
      if (aiResp.status === 429) {
        return new Response(JSON.stringify({ error: "Rate limit exceeded. Try again shortly." }), {
          status: 429,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (aiResp.status === 402) {
        return new Response(JSON.stringify({ error: "AI credits exhausted." }), {
          status: 402,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "AI request failed" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const aiJson = await aiResp.json();
    console.log("AI gateway response:", JSON.stringify(aiJson));
    const content: string = aiJson.choices?.[0]?.message?.content ?? "";

    if (isClarify) {
      const reply = content.trim().replace(/^["']|["']$/g, "");
      return new Response(JSON.stringify({ reply }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let feedback: any;
    try {
      feedback = JSON.parse(extractJson(content));
    } catch (e) {
      console.error("Parse fail:", content);
      return new Response(JSON.stringify({ error: "AI returned invalid JSON" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: inserted, error: insertErr } = await supabase
      .from("sessions")
      .insert({
        user_id: userId,
        question_type,
        question_text,
        user_answer,
        overall_score: feedback.overall_score ?? 0,
        full_feedback_json: feedback,
        company: company || null,
      })
      .select("id")
      .single();

    if (insertErr) {
      console.error("Insert failed:", insertErr);
      return new Response(JSON.stringify({ error: "Failed to save session" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ id: inserted.id, feedback }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("generate-feedback error:", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
