import React, { useEffect, useRef, useState } from "react";
import {
  GoogleAuthProvider, isSignInWithEmailLink, onAuthStateChanged, sendSignInLinkToEmail, signInWithEmailLink, signInWithPopup, signOut
} from "firebase/auth";
import { Award, Check, Copy, ExternalLink, LogOut, Mail, RefreshCw, Sparkles, X } from "lucide-react";
import { copyText } from "../utils/clipboard";
import { organizerAuth, organizerRequest, type OrganizerGateway } from "./organizerApi";

const EMAIL_KEY = "swingscore_signup_email";

interface Me {
  email: string;
  gateway: OrganizerGateway | null;
  hasUsedTrial: boolean;
}

const PLANS = [
  { id: "monthly", label: "Monthly", price: "$15", per: "a month" },
  { id: "yearly", label: "Yearly", price: "$40", per: "a year", note: "Save $140" }
] as const;

const buttonClass = "inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200";
const primaryButtonClass = "inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-600/20";
const inputClass = "w-full px-3.5 py-2.5 text-sm rounded-xl border bg-slate-800 border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-violet-500";
const cardClass = "p-5 rounded-2xl border border-slate-800 bg-slate-900";

function describeSignInError(error: any): string {
  const code = String(error?.code || "");
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return "";
  if (code === "auth/invalid-email") return "That email address doesn't look right.";
  if (code === "auth/invalid-action-code" || code === "auth/expired-action-code") return "That sign-in link has expired or was already used. Send a new one.";
  if (code === "auth/operation-not-allowed") return "That way of signing in isn't turned on yet.";
  return error?.message || "Sign-in didn't work. Please try again.";
}

function hoursLeft(until?: number) {
  const hours = Math.max(0, Math.ceil(((until || 0) - Date.now()) / 3600000));
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

function CopyField({ label, value, id }: { label: string; value: string; id: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div>
      <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <span id={id} className="font-mono text-xl font-bold tracking-widest text-slate-100">{value}</span>
        <button
          type="button"
          aria-label={`Copy ${label}`}
          onClick={async () => {
            setCopied(await copyText(value));
            setTimeout(() => setCopied(null), 1500);
          }}
          className="p-1.5 rounded-lg text-slate-400 hover:text-violet-400 hover:bg-violet-500/10 cursor-pointer"
        >
          {copied === null ? <Copy className="w-4 h-4" /> : copied ? <Check className="w-4 h-4 text-green-500" /> : <X className="w-4 h-4 text-rose-500" />}
        </button>
      </div>
    </div>
  );
}

export default function StartApp() {
  const [isSignedIn, setIsSignedIn] = useState<boolean | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [linkSentTo, setLinkSentTo] = useState("");
  const [needsEmailToFinish, setNeedsEmailToFinish] = useState(false);
  const [communityName, setCommunityName] = useState("");
  const [busy, setBusy] = useState("");

  // Finishing an email sign-in link. The same browser remembers the address;
  // another one asks for it again. A link works once, so it's only tried once.
  const isFinishingLinkRef = useRef(false);
  useEffect(() => {
    if (isFinishingLinkRef.current || !isSignInWithEmailLink(organizerAuth, window.location.href)) return;
    isFinishingLinkRef.current = true;
    let saved = "";
    try {
      saved = localStorage.getItem(EMAIL_KEY) || "";
    } catch {}
    if (saved) finishEmailLink(saved);
    else setNeedsEmailToFinish(true);
  }, []);

  useEffect(() => onAuthStateChanged(organizerAuth, (user) => {
    setIsSignedIn(!!user);
    if (!user) setMe(null);
  }), []);

  const loadMe = () => organizerRequest<Me>("/api/organizer/me", undefined, "GET").then(setMe).catch((err) => setError(err.message));

  useEffect(() => {
    if (isSignedIn) loadMe();
  }, [isSignedIn]);

  // Back from Stripe: the webhook may take a moment to mark the gateway paid.
  useEffect(() => {
    if (!isSignedIn || new URLSearchParams(window.location.search).get("checkout") !== "done") return;
    const timer = setInterval(loadMe, 3000);
    const stop = setTimeout(() => clearInterval(timer), 30000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [isSignedIn]);

  async function finishEmailLink(address: string) {
    setError("");
    try {
      await signInWithEmailLink(organizerAuth, address, window.location.href);
      try {
        localStorage.removeItem(EMAIL_KEY);
      } catch {}
      setNeedsEmailToFinish(false);
      window.history.replaceState(null, "", "/start/");
    } catch (err) {
      setError(describeSignInError(err));
    }
  }

  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(label);
    setError("");
    try {
      await action();
    } catch (err: any) {
      setError(describeSignInError(err));
    } finally {
      setBusy("");
    }
  };

  const signInWithGoogle = () => run("google", async () => {
    await signInWithPopup(organizerAuth, new GoogleAuthProvider());
  });

  const sendEmailLink = (e: React.FormEvent) => {
    e.preventDefault();
    run("email", async () => {
      await sendSignInLinkToEmail(organizerAuth, email.trim(), { url: `${window.location.origin}/start/`, handleCodeInApp: true });
      try {
        localStorage.setItem(EMAIL_KEY, email.trim());
      } catch {}
      setLinkSentTo(email.trim());
    });
  };

  const createGateway = (e: React.FormEvent) => {
    e.preventDefault();
    run("create", async () => {
      const { gateway } = await organizerRequest<{ gateway: OrganizerGateway }>("/api/organizer/communities", { name: communityName });
      setMe((prev) => (prev ? { ...prev, gateway, hasUsedTrial: true } : prev));
    });
  };

  const openGateway = () => run("open", async () => {
    const { path } = await organizerRequest<{ path: string }>("/api/organizer/admin-link");
    window.location.href = path;
  });

  const subscribe = (plan: string) => run(`plan-${plan}`, async () => {
    if (!me?.gateway && !communityName.trim()) throw new Error("Enter your community's name first.");
    const { url } = await organizerRequest<{ url: string }>("/api/organizer/checkout", { plan, communityName });
    window.location.href = url;
  });

  const manageBilling = () => run("billing", async () => {
    const { url } = await organizerRequest<{ url: string }>("/api/organizer/billing-portal");
    window.location.href = url;
  });

  const gateway = me?.gateway;
  const isPaid = gateway?.status === "active" || gateway?.status === "grace";

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800">
        <div className="max-w-xl mx-auto px-4 py-3 flex items-center gap-3">
          <span className="p-1.5 rounded-xl bg-violet-600"><Award className="w-5 h-5 text-white" /></span>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-extrabold tracking-tight">SwingScore</h1>
            {me && <p className="text-[11px] text-slate-500 truncate">{me.email}</p>}
          </div>
          {isSignedIn && (
            <button type="button" id="start-sign-out-btn" onClick={() => signOut(organizerAuth)} className={buttonClass}>
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </button>
          )}
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 py-8 space-y-5">
        {error && <p id="start-error" role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm text-rose-300">{error}</p>}

        {needsEmailToFinish && !isSignedIn && (
          <form className={`${cardClass} space-y-3`} onSubmit={(e) => { e.preventDefault(); finishEmailLink(email.trim()); }}>
            <h2 className="text-base font-bold">Confirm your email</h2>
            <p className="text-sm text-slate-400">You opened the sign-in link in a different browser. Enter the email you used to finish signing in.</p>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputClass} />
            <button type="submit" className={`${primaryButtonClass} w-full`}>Finish signing in</button>
          </form>
        )}

        {isSignedIn === false && !needsEmailToFinish && (
          <>
            <div className="text-center py-4">
              <Sparkles className="w-9 h-9 mx-auto text-violet-400" />
              <h2 className="mt-3 text-2xl font-extrabold tracking-tight">Try SwingScore free for 48 hours</h2>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed">
                Get a practice gateway with sample dancers and judges, and run a whole contest from check-in to published results. The 48 hours start the first time you sign in to it. Like what you tried? Subscribe for only $15 a month or $40 a year.
              </p>
            </div>
            <div className={`${cardClass} space-y-4`}>
              <button type="button" id="start-google-btn" onClick={signInWithGoogle} disabled={!!busy} className={`${primaryButtonClass} w-full`}>
                Continue with Google
              </button>
              <div className="flex items-center gap-3 text-[11px] text-slate-500"><span className="flex-1 h-px bg-slate-800" />or<span className="flex-1 h-px bg-slate-800" /></div>
              {linkSentTo ? (
                <p id="start-link-sent" className="text-sm text-slate-300 text-center">
                  <Mail className="w-5 h-5 mx-auto mb-2 text-violet-400" />
                  We sent a sign-in link to <strong>{linkSentTo}</strong>. Open it on this device to continue.
                </p>
              ) : (
                <form onSubmit={sendEmailLink} className="space-y-2">
                  <input id="start-email-input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputClass} />
                  <button type="submit" id="start-email-btn" disabled={!!busy} className={`${buttonClass} w-full py-2.5`}>
                    <Mail className="w-4 h-4" />
                    {busy === "email" ? "Sending..." : "Email me a sign-in link"}
                  </button>
                </form>
              )}
            </div>
            <p className="text-center text-xs text-slate-500">Your email is your gateway's account: one gateway per email, which you can come back to here any time.</p>
          </>
        )}

        {isSignedIn && !me && !error && (
          <div className="py-16 flex justify-center"><RefreshCw className="w-6 h-6 text-violet-500 animate-spin" /></div>
        )}

        {me && !gateway && !me.hasUsedTrial && (
          <form onSubmit={createGateway} className={`${cardClass} space-y-3`}>
            <h2 className="text-base font-bold">Name your community</h2>
            <p className="text-sm text-slate-400">This name goes with your gateway code. It's what your dancers and staff will see.</p>
            <input id="start-community-name" required maxLength={60} value={communityName} onChange={(e) => setCommunityName(e.target.value)} placeholder="e.g. Western Michigan Westies" className={inputClass} />
            <button type="submit" id="start-create-btn" disabled={!!busy} className={`${primaryButtonClass} w-full`}>
              {busy === "create" ? "Creating your practice gateway..." : "Start my 48-hour practice"}
            </button>
          </form>
        )}

        {me && !gateway && me.hasUsedTrial && (
          <div className={`${cardClass} space-y-2`}>
            <h2 className="text-base font-bold">Your practice gateway has ended</h2>
            <p className="text-sm text-slate-400">Each email gets one 48-hour practice. Name your community and subscribe below to get your gateway.</p>
            <input id="start-paid-community-name" required maxLength={60} value={communityName} onChange={(e) => setCommunityName(e.target.value)} placeholder="Your community's name" className={inputClass} />
          </div>
        )}

        {gateway && (
          <div id="start-gateway" className={`${cardClass} space-y-4`}>
            <div>
              <h2 className="text-lg font-bold">{gateway.name}</h2>
              <p id="start-gateway-status" className={`text-xs font-semibold mt-1 ${gateway.block ? "text-rose-400" : gateway.status === "trial" ? "text-amber-400" : gateway.status === "grace" ? "text-amber-400" : "text-green-400"}`}>
                {gateway.block === "trial_ended" ? "Practice period over: subscribe to keep using it"
                  : gateway.block === "payment_needed" ? "Payment overdue: update billing to keep using it"
                  : gateway.block ? "Locked"
                  : gateway.status === "trial" ? (gateway.trialEndsAt ? `Practice gateway · ${hoursLeft(gateway.trialEndsAt)} left` : "Practice gateway · your 48 hours start when you first sign in")
                  : gateway.status === "grace" ? `Payment problem · ${hoursLeft(gateway.graceEndsAt)} to fix it`
                  : "Subscribed"}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <CopyField label="Gateway code" value={gateway.gatewayCode} id="start-gateway-code" />
              <CopyField label="Admin passcode" value={gateway.adminPasscode} id="start-admin-passcode" />
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">Keep these safe: anyone with both can run your gateway. They're always here when you sign in with this email.</p>
            {!gateway.block && (
              <button type="button" id="start-open-gateway-btn" onClick={openGateway} disabled={!!busy} className={`${primaryButtonClass} w-full`}>
                <ExternalLink className="w-4 h-4" />
                {busy === "open" ? "Opening..." : "Open my gateway"}
              </button>
            )}
          </div>
        )}

        {me && !isPaid && (gateway || me.hasUsedTrial) && (
          <div id="start-plans" className={`${cardClass} space-y-3`}>
            <h2 className="text-base font-bold">Subscribe</h2>
            <p className="text-sm text-slate-400">Keep your gateway, links and passcodes. Practice dancers and contests are cleared so you start clean.</p>
            <div className="grid grid-cols-2 gap-3">
              {PLANS.map((plan) => (
                <button
                  key={plan.id}
                  type="button"
                  id={`start-plan-${plan.id}`}
                  onClick={() => subscribe(plan.id)}
                  disabled={!!busy}
                  className="p-4 rounded-xl border border-slate-700 bg-slate-800 hover:border-violet-500 text-left cursor-pointer transition-all disabled:opacity-50"
                >
                  <span className="block text-xs text-slate-400">{plan.label}</span>
                  <span className="block text-2xl font-extrabold">{plan.price}</span>
                  <span className="block text-xs text-slate-400">{plan.per}</span>
                  {"note" in plan && <span className="block mt-1 text-[11px] font-semibold text-green-400">{plan.note}</span>}
                </button>
              ))}
            </div>
          </div>
        )}

        {isPaid && (
          <button type="button" id="start-billing-btn" onClick={manageBilling} disabled={!!busy} className={`${buttonClass} w-full py-2.5`}>
            Manage billing
          </button>
        )}
      </main>
    </div>
  );
}
