import { useSyncExternalStore } from "react";

import { getAskThreads } from "./ask-thread-recorder";
import { askThreadMessageCount, askThreadTitle } from "./ask-threads";
import { askThreadsCopy } from "./copy/ask-threads-copy";
import { useMoneyPrivacy } from "./money-privacy";
import { useNewLookSettingsStyles } from "./new-look-settings-styles";

const copy = askThreadsCopy;

// The thread lists the new-look shell mounts over a page (DOMAIN.md "Ask
// Thread"): conversations grouped Today / This week / Earlier, newest first,
// and the Archived list. Each row shows the first question (numbers covered
// while money is hidden), the page it started on and its message count.
// Opening is the shell's (resumeAskThread, then go to the page); these only
// list, archive and unarchive. In the Ask chunk only.

function useThreadsVersion(threads) {
  return useSyncExternalStore(threads.subscribe, threads.getVersion, threads.getVersion);
}

function ThreadRow({ thread, moneyHidden, onOpen, action }) {
  return (
    <li className="ask-thread-row" data-ask-thread={thread.id}>
      <button type="button" className="ask-thread-open" onClick={() => onOpen(thread)}>
        <span className="ask-thread-title">{askThreadTitle(thread, { moneyHidden })}</span>
        <span className="ask-thread-meta">{copy.meta(thread.page.route, askThreadMessageCount(thread))}</span>
      </button>
      {action}
    </li>
  );
}

/**
 * @param {{ onOpen: (thread: import("./ask-threads").AskThread) => void, threads?: ReturnType<typeof getAskThreads> }} props
 */
export function AskThreadsList({ onOpen, threads = getAskThreads() }) {
  useThreadsVersion(threads);
  useNewLookSettingsStyles();
  const { areTotalsVisible } = useMoneyPrivacy();
  const groups = threads.listThreads();
  if (!groups.length) {
    return <p className="ask-threads-empty">{copy.empty}</p>;
  }
  return (
    <nav className="ask-threads" aria-label={copy.listLabel}>
      {groups.map((group) => (
        <section key={group.bucket} className="ask-threads-group">
          <h3 className="ask-threads-heading">{copy.buckets[group.bucket]}</h3>
          <ul className="ask-threads-rows">
            {group.threads.map((thread) => (
              <ThreadRow
                key={thread.id}
                thread={thread}
                moneyHidden={!areTotalsVisible}
                onOpen={onOpen}
                action={<button type="button" className="ask-thread-action" onClick={() => threads.archive(thread.id)}>{copy.archive}</button>}
              />
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/**
 * @param {{ onOpen: (thread: import("./ask-threads").AskThread) => void, threads?: ReturnType<typeof getAskThreads> }} props
 */
export function AskArchivedThreads({ onOpen, threads = getAskThreads() }) {
  useThreadsVersion(threads);
  useNewLookSettingsStyles();
  const { areTotalsVisible } = useMoneyPrivacy();
  const archived = threads.listArchived();
  if (!archived.length) {
    return <p className="ask-threads-empty">{copy.archivedEmpty}</p>;
  }
  return (
    <nav className="ask-threads" aria-label={copy.archivedLabel}>
      <ul className="ask-threads-rows">
        {archived.map((thread) => (
          <ThreadRow
            key={thread.id}
            thread={thread}
            moneyHidden={!areTotalsVisible}
            onOpen={onOpen}
            action={<button type="button" className="ask-thread-action" onClick={() => threads.unarchive(thread.id)}>{copy.unarchive}</button>}
          />
        ))}
      </ul>
    </nav>
  );
}
