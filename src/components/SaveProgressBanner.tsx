import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import posthog from "posthog-js";

interface Props {
  onSaved: () => void;
}

export function SaveProgressBanner({ onSaved }: Props) {
  const [step, setStep] = useState<"email" | "password">("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [nudge, setNudge] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleEmailSubmit = () => {
    if (!email.trim()) { setError("Please enter your email"); return; }
    setStep("password");
    setError(null);
  };

const handleSave = async () => {
    if (!password || password.length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // Step 1 — capture anon ID and profile BEFORE session switches
      const { data: { user: anonUser } } = await supabase.auth.getUser();
      const anonId = anonUser?.id;
      console.log("STEP 1 - anonId:", anonId);

      // Step 2 — read anonymous profile NOW while we still own it
      const { data: anonProfile } = await supabase
        .from("profiles")
        .select("interview_date, target_company, interviews")
        .eq("user_id", anonId)
        .maybeSingle();
      console.log("STEP 2 - anonProfile:", JSON.stringify(anonProfile));

      // Get one-time proof that we own this guest session, before the session switches.
      // If this fails we stop here, so the guest keeps their data and can try again.
      let claimToken: string | null = null;
      if (anonUser?.is_anonymous) {
        const { data, error: claimError } = await supabase.rpc("create_guest_claim");
        if (claimError) throw new Error("Couldn't save your progress. Please try again.");
        claimToken = data;
      }

      // Step 3 — create permanent account
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({ email, password });
      if (signUpError) throw signUpError;
      const newUserId = signUpData.user?.id ?? signUpData.session?.user?.id;
      console.log("STEP 3 - newUserId:", newUserId);

      // Step 4 — sign in (session switches here)
      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({ email, password });
      if (signInError) throw signInError;
      const finalUserId = newUserId ?? signInData.user?.id;
      console.log("STEP 4 - signed in as:", finalUserId);

      // Step 5 — move the guest's sessions and custom questions using that proof
      if (anonId && finalUserId && anonId !== finalUserId) {
        if (claimToken) {
          const { error: migrateError } = await supabase.rpc("claim_guest_data", { p_token: claimToken });
          if (migrateError) console.error("STEP 5 - claim failed:", migrateError.message);
        }

        // Step 6 — migrate interviews table rows from anon user to new user
        // First try DB migration (works if anon rows exist)
        await supabase
          .from("interviews")
          .update({ user_id: finalUserId })
          .eq("user_id", anonId);

        // Also insert from localStorage in case RLS blocked the anon insert
        const lsCompany = localStorage.getItem("pmic.targetCompany");
        const lsDate = localStorage.getItem("pmic.interviewDate");
        if (lsCompany && lsDate) {
          // Only insert if no interviews exist yet for this user
          const { data: existing } = await supabase
            .from("interviews")
            .select("id")
            .eq("user_id", finalUserId)
            .limit(1);
          if (!existing || existing.length === 0) {
            await supabase.from("interviews").insert({
              user_id: finalUserId,
              company: lsCompany,
              interview_date: lsDate,
              role: "Product Manager",
              round: "Product Sense",
            });
          }
        }
        console.log("STEP 6 - interviews migration done");
      }
      // Step 7 — send welcome email using anon key directly (session may be unstable after signup)
      try {
        const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
        const supabaseAnonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
        const emailRes = await fetch(`${supabaseUrl}/functions/v1/send-welcome-email`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${supabaseAnonKey}`,
            "apikey": supabaseAnonKey,
          },
          body: JSON.stringify({ email }),
        });
        const emailData = await emailRes.json();
        console.log("STEP 7 - welcome email:", emailRes.status, JSON.stringify(emailData));
      } catch (emailErr) {
        console.error("STEP 7 - welcome email error:", emailErr);
      }

      posthog.capture("anonymous_user_signed_up", {
        nudge_enabled: nudge,
        source: "save_progress_banner",
      });

      onSaved();
    } catch (e) {
      console.error("handleSave error:", e instanceof Error ? e.message : e);
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{
      border: "1px solid #e5e5e5", borderRadius: "12px",
      padding: "20px", backgroundColor: "#fafafa",
      marginTop: "16px", fontFamily: "Inter, system-ui, sans-serif",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
        <span style={{ fontSize: "16px" }}>💾</span>
        <span style={{ fontSize: "15px", fontWeight: 600, color: "#1a1a1a" }}>
          Want to keep this result?
        </span>
      </div>
      <p style={{ fontSize: "13px", color: "#666", margin: "0 0 16px", lineHeight: 1.5 }}>
        Save your history and get interview countdown reminders.
      </p>

      {step === "email" ? (
        <>
          <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="your@email.com"
              onKeyDown={(e) => e.key === "Enter" && handleEmailSubmit()}
              style={{ flex: 1, height: "40px", padding: "0 12px", border: "1px solid #e5e5e5", borderRadius: "8px", fontSize: "14px", fontFamily: "inherit", outline: "none" }}
            />
            <button
              type="button"
              onClick={handleEmailSubmit}
              style={{ height: "40px", padding: "0 16px", backgroundColor: "#534AB7", color: "#ffffff", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 500, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}
            >
              Save →
            </button>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: "#444", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={nudge}
              onChange={(e) => setNudge(e.target.checked)}
              style={{ width: "14px", height: "14px", cursor: "pointer" }}
            />
            Send me interview countdown reminders
          </label>
        </>
      ) : (
        <>
          <p style={{ fontSize: "13px", color: "#444", marginBottom: "12px" }}>
            Almost done — set a password for <strong>{email}</strong>
          </p>
          <div style={{ display: "flex", gap: "8px", marginBottom: "8px" }}>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
              onKeyDown={(e) => e.key === "Enter" && handleSave()}
              style={{ flex: 1, height: "40px", padding: "0 12px", border: "1px solid #e5e5e5", borderRadius: "8px", fontSize: "14px", fontFamily: "inherit", outline: "none" }}
            />
            <button
              type="button"
              onClick={handleSave}
              disabled={submitting}
              style={{ height: "40px", padding: "0 16px", backgroundColor: "#534AB7", color: "#ffffff", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 500, cursor: submitting ? "not-allowed" : "pointer", fontFamily: "inherit", opacity: submitting ? 0.7 : 1, whiteSpace: "nowrap" }}
            >
              {submitting ? "Saving…" : "Create account"}
            </button>
          </div>
          <button
            type="button"
            onClick={() => { setStep("email"); setError(null); }}
            style={{ background: "none", border: "none", color: "#888", fontSize: "12px", cursor: "pointer", padding: 0, fontFamily: "inherit" }}
          >
            ← Use a different email
          </button>
        </>
      )}

      {error && (
        <div style={{ marginTop: "8px", fontSize: "12px", color: "#dc2626" }}>{error}</div>
      )}

      <div style={{ marginTop: "12px", borderTop: "1px solid #e5e5e5", paddingTop: "10px" }}>
        <a href="/auth" style={{ fontSize: "12px", color: "#888", textDecoration: "none" }}>
          Already have an account? Sign in
        </a>
      </div>
    </div>
  );
}
