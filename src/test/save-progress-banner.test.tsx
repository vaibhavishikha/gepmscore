import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { calls, rpc, auth } = vi.hoisted(() => ({
  calls: [] as string[],
  rpc: vi.fn(),
  auth: { getUser: vi.fn(), signUp: vi.fn(), signInWithPassword: vi.fn() },
}));

vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => {
  const query: Record<string, unknown> = {};
  for (const m of ["select", "eq", "update", "insert", "limit"]) query[m] = () => query;
  query.maybeSingle = async () => ({ data: null });
  return { supabase: { auth, rpc, from: () => query } };
});

import { SaveProgressBanner } from "@/components/SaveProgressBanner";

const createAccount = () => {
  const onSaved = vi.fn();
  render(<SaveProgressBanner onSaved={onSaved} />);
  fireEvent.change(screen.getByPlaceholderText("your@email.com"), { target: { value: "new@example.com" } });
  fireEvent.click(screen.getByText("Save →"));
  fireEvent.change(screen.getByPlaceholderText("At least 6 characters"), { target: { value: "test-pass" } });
  fireEvent.click(screen.getByText("Create account"));
  return onSaved;
};

describe("saving guest progress", () => {
  beforeEach(() => {
    calls.length = 0;
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200, json: async () => ({}) })));
    auth.getUser.mockResolvedValue({ data: { user: { id: "guest", is_anonymous: true } } });
    auth.signUp.mockReset().mockImplementation(async () => {
      calls.push("signUp");
      return { data: { user: { id: "new" } }, error: null };
    });
    auth.signInWithPassword.mockImplementation(async () => {
      calls.push("signIn");
      return { data: { user: { id: "new" } }, error: null };
    });
    rpc.mockReset().mockImplementation(async (name: string) => {
      calls.push(name);
      return { data: name === "create_guest_claim" ? "one-time-token" : null, error: null };
    });
  });

  it("gets proof as the guest, then claims with only the token", async () => {
    const onSaved = createAccount();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(calls).toEqual(["create_guest_claim", "signUp", "signIn", "claim_guest_data"]);
    expect(rpc).toHaveBeenLastCalledWith("claim_guest_data", { p_token: "one-time-token" });
  });

  it("does not create the account if proof cannot be issued", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "nope" } });
    const onSaved = createAccount();
    await screen.findByText(/Couldn't save your progress/);
    expect(auth.signUp).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
