// The small dot on "Settings": one of my queries was resolved / rejected since I last opened "Raise a Query".
import { useEffect, useSyncExternalStore } from "react";
import { useAuth } from "./AuthContext";
import { fetchMine, getSeen, hasRaised, newestClosed, setSeen } from "./queries";
import type { MyQuery } from "./queries";

let dot = false;
const subs = new Set<() => void>();
const checked = new Set<string>(); // uids already checked during this page load
const subscribe = (fn: () => void) => {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
};
export function setQueryDot(v: boolean) {
  if (dot === v) return;
  dot = v;
  subs.forEach((f) => f());
}
export const useQueryDot = () => useSyncExternalStore(subscribe, () => dot, () => false);

export const hasUnseenOutcome = (uid: string, list: MyQuery[]) => newestClosed(list) > getSeen(uid);
// the user looked at the list: remember the newest outcome and clear the dot
export function markQueriesSeen(uid: string, list: MyQuery[]) {
  const newest = newestClosed(list);
  if (newest > getSeen(uid)) setSeen(uid, newest);
  setQueryDot(false);
}

// Mounted once (in Layout). Signed-in users who have raised a query on this device get ONE request per site open.
export function useQueryDotCheck() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  useEffect(() => {
    if (!uid) {
      setQueryDot(false);
      return;
    }
    if (checked.has(uid) || !hasRaised(uid)) return;
    checked.add(uid);
    fetchMine()
      .then((list) => setQueryDot(hasUnseenOutcome(uid, list)))
      .catch(() => checked.delete(uid)); // offline: try again next time
  }, [uid]);
}
