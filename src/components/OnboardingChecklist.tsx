import React from "react";
import { Check, ChevronRight, Circle, Rocket, X } from "lucide-react";
import { AppSettings, CommunityInfo, Competitor } from "../types";

interface OnboardingChecklistProps {
  isDarkMode: boolean;
  community: CommunityInfo | null;
  settings: AppSettings;
  competitors: Competitor[];
  onUpdateSettings: (settings: Partial<AppSettings>) => Promise<void>;
}

interface Step {
  key: string;
  title: string;
  how: string;
  isDone: boolean;
  // Steps nothing in the data can tell us about are ticked by hand.
  isManual?: boolean;
  isOptional?: boolean;
  link?: { href: string; label: string };
}

// A new Admin's first event, step by step. Each step ticks itself off from the
// community's data, and the Admin can hide the card once they're comfortable.
export default function OnboardingChecklist({ isDarkMode, community, settings, competitors, onUpdateSettings }: OnboardingChecklistProps) {
  if (settings.onboardingDismissed) return null;
  const isPractice = community?.status === "trial";
  const completed = settings.completedResults || [];

  const steps: Step[] = [
    {
      key: "event",
      title: "Name your event",
      how: "Open the Admin Control Panel, then Gateway Settings, and set the event name. It's stamped on every result.",
      isDone: !!settings.eventName?.trim()
    },
    {
      key: "share",
      title: "Give your staff their portals",
      how: "On each portal card below, show the QR Code to staff in person, or copy the link and send it with the passcode from the note in the corner.",
      isDone: !!settings.onboardingShared,
      isManual: true
    },
    {
      key: "register",
      title: isPractice ? "Register a dancer of your own" : "Register your dancers",
      how: isPractice
        ? "Open Registration. The sample dancers are ready, and you can add, edit and delete one dancer of your own."
        : "Open Registration and add each dancer with their bib, division and role.",
      isDone: isPractice ? competitors.some((c) => !c.isSample) : competitors.length > 0
    },
    {
      key: "contest",
      title: "Set up a contest",
      how: "In the Admin Control Panel, follow the yellow outlines: Contest Configuration, Scoring Configuration, then the Check-In Sheet. A Floor Coordinator then checks dancers in and finalizes the sheet.",
      isDone: !!settings.currentHeatId || completed.length > 0
    },
    {
      key: "judge",
      title: isPractice ? "Score it with practice judges" : "Judge and complete it",
      how: isPractice
        ? "Under Developer Utilities at the bottom of the Admin Control Panel, Simulate Judges fills in and submits every judge's sheet. Then press Complete Contest."
        : "Judges score on the Judge portal and submit their sheets. Then press Complete Contest in the Admin Control Panel.",
      isDone: completed.length > 0
    },
    {
      key: "publish",
      title: "Publish the results",
      how: "Open the Scoring & Results Ledger and publish the contest. Dancers see it on the Results Terminal.",
      isDone: (settings.publishedHeatIds || []).length > 0
    },
    {
      key: "sheet",
      title: "Connect a results spreadsheet",
      how: "In Gateway Settings, connect a Google Sheet, and every published contest saves to it.",
      isDone: !!settings.spreadsheetConnected,
      isOptional: true
    },
    ...(isPractice ? [{
      key: "subscribe",
      title: "Subscribe to keep your gateway",
      how: "$15 a month or $40 a year. Your gateway, links and passcodes stay; the practice data is cleared.",
      isDone: false,
      link: { href: "/start/", label: "Subscribe" }
    }] : [])
  ];

  const doneCount = steps.filter((step) => step.isDone).length;
  const nextStep = steps.find((step) => !step.isDone && !step.isOptional);

  return (
    <div id="onboarding-checklist" className={`mb-8 p-5 rounded-2xl border ${isDarkMode ? "bg-slate-900 border-violet-500/30" : "bg-white border-violet-300 shadow-sm"}`}>
      <div className="flex items-start gap-3">
        <Rocket className="w-5 h-5 text-violet-500 flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h2 className="text-base font-bold tracking-tight">{isPractice ? "Run your practice event" : "Your first event"}</h2>
          <p className="text-xs text-slate-400 mt-0.5">{doneCount} of {steps.length} done</p>
        </div>
        <button
          type="button"
          id="hide-onboarding-btn"
          onClick={() => onUpdateSettings({ onboardingDismissed: true })}
          aria-label="Hide the getting-started steps"
          title="Hide these steps"
          className="p-1 rounded-lg text-slate-400 hover:text-slate-200 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="mt-3 h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
        <div className="h-full bg-violet-500 transition-all" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
      </div>

      <ol className="mt-4 space-y-2">
        {steps.map((step) => {
          const isNext = step === nextStep;
          return (
            <li key={step.key} className={`p-3 rounded-xl border ${isNext ? "border-amber-400/60 bg-amber-400/5" : isDarkMode ? "border-slate-800" : "border-slate-200"}`}>
              <div className="flex items-start gap-2.5">
                {step.isDone ? <Check className="w-4 h-4 text-green-500 flex-shrink-0 mt-0.5" /> : <Circle className="w-4 h-4 text-slate-500 flex-shrink-0 mt-0.5" />}
                <div className="flex-1 min-w-0">
                  <p className={`text-sm font-semibold ${step.isDone ? "text-slate-400 line-through decoration-slate-500/50" : ""}`}>
                    {step.title}
                    {step.isOptional && <span className="ml-1.5 text-[10px] font-normal text-slate-500">optional</span>}
                  </p>
                  {(isNext || (!step.isDone && step.isOptional)) && <p className="mt-1 text-xs text-slate-400 leading-relaxed">{step.how}</p>}
                  {isNext && step.isManual && (
                    <button
                      type="button"
                      onClick={() => onUpdateSettings({ onboardingShared: true })}
                      className="mt-2 text-xs font-semibold text-violet-400 hover:text-violet-300 cursor-pointer"
                    >
                      Mark as done
                    </button>
                  )}
                  {!step.isDone && step.link && (
                    <a href={step.link.href} className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-violet-400 hover:text-violet-300">
                      {step.link.label}
                      <ChevronRight className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
