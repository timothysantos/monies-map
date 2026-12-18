import { newLookMonthCopy } from "./copy/new-look-month-copy";
import { wordSize } from "./new-look-plan-model";

// The new look's Month blocks (the owner's mocks: fillnum, rails, typebars,
// wordsplit), drawn in the calm style Home uses: one big number in ink,
// hairline rails, lighter type; rose only for over plan. Pure drawing: the
// figures come in already worked out (new-look-plan-model.js).

const copy = newLookMonthCopy;
const wholeDollars = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", minimumFractionDigits: 0, maximumFractionDigits: 0 });

/** Whole dollars, or dots with the money hidden. */
export function moneyText(minor, moneyShown) {
  return moneyShown ? wholeDollars.format(Math.round(minor) / 100) : "••••";
}

// A plan figure (design.md "Openable figures"; money-figures.ts names no
// rule for these): Open plan and Ask about this, never View entries.
export function planFigure(name) {
  return { "data-fig": "plan", "data-fig-plan": "", ...(name ? { "data-fig-name": name } : {}), tabIndex: 0, role: "button" };
}

/**
 * The big number: drawn hollow, filled from the bottom as far as `level`
 * (the share left), in ink; rose when over; plain when money is hidden.
 */
export function FillNumber({ top, text, level, tone, sub, figure = null }) {
  return (
    // The block is the figure: the tall number itself takes no tap (as on
    // Home), so a tap on it reaches the block and opens the plan menu.
    <div className="nl-month nlm-fill" {...(figure ?? {})}>
      <span className="nl-fill-top">{top}</span>
      <span
        className="nl-fillnum nlm-fillnum"
        data-tone={tone}
        style={/** @type {import("react").CSSProperties} */ ({
          "--nl-level": `${Math.round(Math.max(0, Math.min(1, level)) * 100)}%`,
          // Six characters ("$1,240") at full size; longer ones step down.
          "--nl-number-scale": Math.min(1, 6 / Math.max(6, String(text).length)).toFixed(3)
        })}
      >
        {text}
      </span>
      {sub ? <span className="nl-fill-sub">{sub}</span> : null}
    </div>
  );
}

const toneClass = (tone) => (tone === "rose" ? "money-short" : tone === "mint" ? "money-in" : "");

/** The money against the month: two hairline rails on one ruler and one sentence. */
export function MonthRails({ view, moneyShown }) {
  const words = copy.month;
  const monthRight = view.stage === "current"
    ? words.monthRailRight(view.day, view.days)
    : view.stage === "past" ? words.monthRailEnded : words.monthRailNotStarted(`${view.month}-01`);
  const sentence = view.sentence?.verdict === "ahead"
    ? words.ahead(view.sentence.points)
    : view.sentence?.verdict === "behind"
      ? words.behind(view.sentence.points)
      : view.sentence ? words.inStep : null;
  return (
    <div className="nl-rails nlm-rails" role="group" aria-label={words.railsLabel}>
      <div className="nl-rail is-month">
        <div className="nl-rail-head"><span>{words.monthRail}</span><span>{monthRight}</span></div>
        <div className="nl-rail-track"><span className="nl-rail-fill" style={{ width: `${view.monthPercent}%` }} /><span className="nl-rail-tick" style={{ left: `${view.monthPercent}%` }} /></div>
      </div>
      {moneyShown ? (
        <div className="nl-rail is-money" data-over={view.moneyOver || undefined}>
          <div className="nl-rail-head"><span>{words.moneyRail}</span><span>{words.moneyRailRight(moneyText(view.spentMinor, true))}</span></div>
          <div className="nl-rail-track"><span className="nl-rail-fill" style={{ width: `${Math.min(100, view.moneyPercent)}%` }} /><span className="nl-rail-tick" style={{ left: `${view.monthPercent}%` }} /></div>
        </div>
      ) : null}
      {sentence ? (
        <p className="nl-rails-sentence nlm-rails-sentence" data-rails-verdict={view.sentence.verdict}>
          {sentence.map(([text, tone], index) => (
            <span key={index} className={tone ? `${toneClass(tone)} nl-strong` : undefined}>{text}</span>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Categories as name bars: each name set large on its own spent-against-plan
 * bar, the figure on the right. Over plan is rose (name, figure and the
 * bar's end) unless money is hidden, which keeps the bars neutral.
 * @param {{ rows: Array<{ name: string, fill: number, over: boolean, right: string, rightSub: string, figure?: any }>, moneyShown: boolean, label: string }} props
 */
export function TypeBars({ rows, moneyShown, label }) {
  return (
    <ul className="nlm-typebars" aria-label={label}>
      {rows.map((row) => {
        const over = moneyShown && row.over;
        return (
          <li key={row.name} className="nlm-typebar" data-category={row.name} data-over={over || undefined}>
            <span className="nlm-typebar-track">
              <span className="nlm-typebar-fill" style={{ width: `${Math.round(Math.min(1, Math.max(0, row.fill)) * 100)}%` }} />
              <span className="nlm-typebar-name">{row.name}</span>
            </span>
            <span className="nlm-typebar-right">
              <span className={`nlm-typebar-figure${over ? " money-short" : ""}`} {...(row.figure ?? {})}>{row.right}</span>
              <span className="nlm-typebar-sub">{row.rightSub}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Words sized by money: the hollow number is what is still free (solid when
 * nothing is, rose when the words take more than there is), each word grows
 * with the money it takes.
 * @param {{ top: string, bigText: string, state: "free" | "none" | "over" | "hidden", items: Array<{ key: string, name: string, amountMinor: number, amountText: string }>, totalMinor: number }} props
 */
export function WordSplit({ top, bigText, state, items, totalMinor }) {
  return (
    <div className="nlm-wordsplit" data-state={state}>
      <span className="nl-fill-top">{top}</span>
      <span className="nlm-wordsplit-big" data-word-free="">{bigText}</span>
      <p className="nlm-words">
        {items.map((item) => (
          <span key={item.key} className="nlm-word" data-word={item.name} style={{ fontSize: `${wordSize(item.amountMinor, totalMinor, { name: item.name })}px` }}>
            {item.name}<span className="nlm-word-amount">{item.amountText}</span>
          </span>
        ))}
      </p>
    </div>
  );
}
