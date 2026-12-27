// The line on top of the Activity screen while the seller watches an agent, and the way back. See follow.ts.

import { useEffect, useRef, useState } from "react";
import { ended, FOLLOW_EVENT, setFollowing, standing, UNFOLLOW_EVENT, type FollowKind } from "../follow";
import { t } from "../i18n";
import { useLive } from "../live";
import type { Job } from "../types";
import { Spinner } from "./loading";
import type { PageId } from "./ui";

/** Long enough to see that it ended, and how. */
const LOOK_MS = 4000;

interface Trip {
  kind: FollowKind;
  before: Map<string, string>;
}

/** `can` is false where opening another screen would be in the way, such as behind the chat on a phone. */
export function Follow({ page, can, onBack }: { page: PageId; can: boolean; onBack: (kind: FollowKind) => void }) {
  const { board } = useLive();
  const jobs = useRef<Job[]>([]);
  jobs.current = board?.jobs ?? [];
  const [trip, setTrip] = useState<Trip | null>(null);
  const arrived = useRef(false);
  const now = useRef({ page, can });
  now.current = { page, can };
  const goBack = useRef(() => {});

  useEffect(() => {
    const start = (e: Event) => {
      if (!now.current.can || now.current.page === "activity") return; // already watching, or can't
      const kind = (e as CustomEvent<FollowKind>).detail;
      arrived.current = false;
      setFollowing(true);
      setTrip({ kind, before: standing(kind, jobs.current) });
      location.hash = "activity";
    };
    const never = () => goBack.current();
    window.addEventListener(FOLLOW_EVENT, start);
    window.addEventListener(UNFOLLOW_EVENT, never);
    return () => {
      window.removeEventListener(UNFOLLOW_EVENT, never);
      window.removeEventListener(FOLLOW_EVENT, start);
      setFollowing(false);
    };
  }, []);

  const stop = () => {
    setFollowing(false);
    setTrip(null);
  };
  const back = () => {
    if (!trip) return;
    stop();
    onBack(trip.kind);
  };
  goBack.current = back;

  // Opening another screen is the seller's own choice, so nothing moves by itself after that.
  useEffect(() => {
    if (page === "activity") arrived.current = true;
    else if (trip && arrived.current) stop();
  }, [page, trip]);

  const over = trip ? ended(trip.kind, trip.before, board?.jobs ?? []) : null;
  const isOver = over !== null;
  useEffect(() => {
    if (!isOver) return;
    const timer = setTimeout(back, LOOK_MS);
    return () => clearTimeout(timer);
  }, [isOver, trip]);

  if (!trip || page !== "activity") return null;
  return (
    <div className={`follow${over ? (over.state === "problem" ? " problem" : " over") : ""}`} role="status">
      {over ? <span className="follow-mark" aria-hidden>{over.state === "problem" ? "✕" : "✓"}</span> : <Spinner />}
      <p>
        {!over ? t("You can watch the work here. I'll take you back when it's done.")
          : over.state === "problem" ? t("It didn't work this time. I'm taking you back, so you can try again.")
          : over.state === "waiting" ? t("It's ready. I'm taking you back to read it.")
          : t("It's done. I'm taking you back to the answer.")}
      </p>
      <div>
        <button className="primary" onClick={back}>{t("Go back now")}</button>
        <button onClick={stop}>{t("Stay here")}</button>
      </div>
      {over && <i className="follow-time" style={{ animationDuration: `${LOOK_MS}ms` }} aria-hidden />}
    </div>
  );
}
