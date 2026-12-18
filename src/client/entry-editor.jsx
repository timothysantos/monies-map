import { ArrowLeftRight } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import { cloneElement, useEffect, useRef, useState } from "react";

import { CategoryAppearancePopover } from "./category-visuals";
import { messages } from "./copy/en-SG";
import { entriesMessages } from "./copy/en-SG-entries";
import { entryTypeLabel } from "./enum-labels";
import { selectAllOnFocus } from "./focus-utils";
import { showsPostDateField } from "./entry-helpers";
import { moniesClient } from "./monies-client-service";
import { TotalsVisibilityToggle } from "./money-privacy";
import { PickerRow } from "./detail-field-rows";
import { ResponsiveSelect } from "./responsive-select";
import { SheetDialog } from "./sheet-dialog";
import { CategoryGlyph } from "./ui-components";
import { DetailRow, DetailRows, LeadCard, MetaChip } from "./ui/lead-support-detail";
import { useRouteWorkBusy } from "./use-route-work-status";
import { useIsMobileLayout } from "./use-viewport";
import { moneyToneClass } from "./money-tone-class";
import { entryAmountTone } from "../domain/money-tone";
import { getBankFactsLockMessage, getEntryTypeOptions, getTransferDirectionForTypeSwitch } from "./entry-type-options";
import { paletteColour } from "./palette-colour";
import { LimitHint } from "./limit-hint";
import { defaultEntryTime } from "../lib/entry-time";
import { ENTRY_DESCRIPTION_MAX, ENTRY_NOTE_MAX } from "./input-limits";
import { limitsCopy } from "./copy/limits-copy";

const {
  categories: categoryService,
  entries: entryService,
  format: formatService
} = moniesClient;

// Shared field layout for creating and editing entries. Callers keep ownership of
// persistence so row editing and draft creation can each preserve their own flow.
export function EntryEditorFields({
  entry,
  categories,
  categoryOptions,
  accountOptions,
  ownerOptions,
  splitPercentValue,
  amountMinorValue = undefined,
  amountInputValue = undefined,
  lockTransferCategory = false,
  bankFactsLocked = false,
  onChange,
  onAmountChange = undefined,
  onCategoryAppearanceChange,
  onCategoryQuickSave = undefined,
  isCategoryQuickSaving = false,
  onOwnerChange,
  onSplitPercentChange,
  transferTools = null
}) {
  const displayCategoryName = lockTransferCategory && entry.entryType === "transfer" ? "Transfer" : entry.categoryName;
  const category = categoryService.get(categories, { categoryName: displayCategoryName });
  const categoryTheme = categoryService.getTheme(
    categories,
    { categoryName: displayCategoryName },
    0
  );
  // Income is money in; an expense is a plain outflow and a transfer neutral.
  const typeToneClass = `entry-edit-tone ${moneyToneClass(entryAmountTone(entry.entryType, entry.entryType === "income" ? 1 : -1))}`;
  const resolvedAmountMinor = typeof amountMinorValue === "number" ? amountMinorValue : entry.amountMinor;
  const resolvedAmountInput = amountInputValue
    ?? entry.amountInput
    ?? formatService.formatEditableMinorInput(resolvedAmountMinor);
  const [amountDraft, setAmountDraft] = useState(resolvedAmountInput);
  const [categoryQuickSaveOpen, setCategoryQuickSaveOpen] = useState(false);
  useRouteWorkBusy(categoryQuickSaveOpen);
  const [quickSaveCategoryName, setQuickSaveCategoryName] = useState("");
  const quickSaveCategoryNameRef = useRef("");
  const bankFactsLockMessage = getBankFactsLockMessage(entry);
  // Posted date shows only for a draft that carries one, and then stays, so
  // clearing it mid-edit never takes the field away (2026-12-18).
  const [showsPostDate, setShowsPostDate] = useState(() => showsPostDateField(false, entry.postDate));
  if (showsPostDateField(showsPostDate, entry.postDate) !== showsPostDate) setShowsPostDate(true);

  useEffect(() => {
    setAmountDraft(resolvedAmountInput);
  }, [resolvedAmountInput, entry.id]);

  function handleAmountDraftChange(nextValue) {
    setAmountDraft(nextValue);
    if (!nextValue.trim()) {
      onChange({ amountInput: "", amountMinor: 0 });
      return;
    }

    const nextAmountMinor = Math.max(0, formatService.parseMoneyInput(nextValue, resolvedAmountMinor));
    onChange({
      amountInput: nextValue,
      amountMinor: nextAmountMinor
    });
  }

  function handleCategoryChange(nextCategoryName) {
    const categoryPatch = categoryService.buildPatch(categories, nextCategoryName);
    onChange(categoryPatch);
    if (onCategoryQuickSave && nextCategoryName !== entry.categoryName) {
      quickSaveCategoryNameRef.current = nextCategoryName;
      setQuickSaveCategoryName(nextCategoryName);
      setCategoryQuickSaveOpen(true);
    }
  }

  const categorySelect = (
    <ResponsiveSelect
      className="table-edit-input"
      title={entriesMessages.editCategory}
      value={entry.categoryName}
      options={categoryOptions.map((option) => {
        const optionCategory = categories.find((categoryItem) => categoryItem.name === option);
        return {
          value: option,
          label: option,
          iconKey: optionCategory?.iconKey,
          colorHex: optionCategory?.colorHex,
          icon: optionCategory ? <CategoryGlyph iconKey={optionCategory.iconKey} /> : null
        };
      })}
      categoryPick={{ description: entry.description }}
      onValueChange={handleCategoryChange}
    />
  );

  return (
    <>
      {bankFactsLocked ? (
        <p className="field-help entry-edit-lock-message" role="status">
          {bankFactsLockMessage}
        </p>
      ) : null}
      <div className="entry-edit-grid">
        <label>
          <span>{entriesMessages.editCategory}</span>
          <div className="entry-category-field">
            {category && onCategoryAppearanceChange ? (
              <CategoryAppearancePopover
                category={category}
                onChange={onCategoryAppearanceChange}
              />
            ) : (
              <span
                className="category-icon category-icon-static"
                style={{ "--category-color": paletteColour(categoryTheme.color) }}
              >
                <CategoryGlyph iconKey={categoryTheme.iconKey} />
              </span>
            )}
            {lockTransferCategory && entry.entryType === "transfer" ? (
              <input
                className="table-edit-input"
                value="Transfer"
                readOnly
              />
            ) : onCategoryQuickSave ? (
              <Popover.Root open={categoryQuickSaveOpen} onOpenChange={setCategoryQuickSaveOpen}>
                <Popover.Anchor className="entry-category-save-anchor">
                  {categorySelect}
                </Popover.Anchor>
                <Popover.Portal>
                  <Popover.Content className="entry-category-save-popover" sideOffset={8} align="start">
                    <strong>{entriesMessages.saveCategoryPrompt}</strong>
                    <p>{entriesMessages.saveCategoryPromptDetail}</p>
                    <div className="entry-category-save-actions">
                      <button
                        type="button"
                        className="dialog-primary"
                        disabled={isCategoryQuickSaving}
                        onClick={async () => {
                          const categoryName = quickSaveCategoryNameRef.current || quickSaveCategoryName || entry.categoryName;
                          const saved = await onCategoryQuickSave(categoryService.buildPatch(categories, categoryName));
                          if (saved) {
                            quickSaveCategoryNameRef.current = "";
                            setQuickSaveCategoryName("");
                            setCategoryQuickSaveOpen(false);
                          }
                        }}
                      >
                        {isCategoryQuickSaving ? messages.common.saving : entriesMessages.saveCategoryNow}
                      </button>
                      <button type="button" className="subtle-action" disabled={isCategoryQuickSaving} onClick={() => {
                        quickSaveCategoryNameRef.current = "";
                        setQuickSaveCategoryName("");
                        setCategoryQuickSaveOpen(false);
                      }}>
                        {entriesMessages.cancelEdit}
                      </button>
                    </div>
                    <Popover.Arrow className="category-popover-arrow" />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            ) : (
              categorySelect
            )}
          </div>
        </label>
        <label>
          <span>{entriesMessages.editDate}</span>
          <input
            className="table-edit-input"
            type="date"
            value={entry.date}
            disabled={bankFactsLocked}
            enterKeyHint="next"
            onChange={(event) => onChange({ date: event.target.value })}
          />
        </label>
        <label>
          <span>{entriesMessages.editTime}</span>
          {/* A new entry made today starts at the time now, as the server would
              save it; clearing the field saves no time. */}
          <input
            className="table-edit-input"
            type="time"
            value={entry.time ?? defaultEntryTime(entry.date) ?? ""}
            enterKeyHint="next"
            onChange={(event) => onChange({ time: event.target.value })}
          />
        </label>
        {/* The posted date is the bank's (when the charge settles): a new
            entry typed by hand has none, and the statement fills it in. Only
            a draft that carries one shows it, and keeps showing it once
            cleared (2026-12-18); the entry's card can still set it once
            saved. */}
        {showsPostDate ? (
          <label>
            <span>{entriesMessages.editPostDate}</span>
            <input
              className="table-edit-input"
              type="date"
              value={entry.postDate ?? ""}
              disabled={bankFactsLocked}
              enterKeyHint="next"
              onChange={(event) => onChange({ postDate: event.target.value || undefined })}
            />
          </label>
        ) : null}
        <label>
          <span>{entriesMessages.editWallet}</span>
          <ResponsiveSelect
            className="table-edit-input"
            title={entriesMessages.editWallet}
            value={entry.accountId ?? entry.accountName}
            disabled={bankFactsLocked}
            options={accountOptions.map((option) => ({
              value: option.value,
              label: option.label
            }))}
            onValueChange={(nextValue) => {
              const selectedAccount = accountOptions.find((option) => option.value === nextValue);
              onChange({
                accountId: selectedAccount?.value,
                accountName: selectedAccount?.accountName ?? nextValue,
                accountOwnerLabel: selectedAccount?.ownerLabel
              });
            }}
          />
        </label>
        <label>
          <span>{entriesMessages.editOwner}</span>
          <ResponsiveSelect
            className="table-edit-input"
            title={entriesMessages.editOwner}
            value={entry.ownerName ?? ""}
            options={ownerOptions.map((person) => ({ value: person, label: person }))}
            onValueChange={onOwnerChange}
          />
        </label>
        <label>
          <span>{entriesMessages.editAmount}</span>
          <div className="money-input-with-visibility">
            <input
              className={`table-edit-input table-edit-input-money ${typeToneClass}`}
              type="text"
              inputMode="decimal"
              value={amountDraft}
              placeholder="0.00"
              disabled={bankFactsLocked}
              enterKeyHint="next"
              onMouseDown={selectAllOnFocus}
              onFocus={selectAllOnFocus}
              onInput={(event) => handleAmountDraftChange(event.currentTarget.value)}
              onChange={(event) => handleAmountDraftChange(event.target.value)}
              onBlur={(event) => {
                const blurAmountMinor = Math.max(0, formatService.parseMoneyInput(event.target.value, resolvedAmountMinor));
                // Leaving the field empty keeps it empty, not "0".
                const formattedAmountInput = event.target.value.trim() === ""
                  ? ""
                  : formatService.formatEditableMinorInput(blurAmountMinor);
                setAmountDraft(formattedAmountInput);
                if (onAmountChange) {
                  onAmountChange({
                    amountInput: formattedAmountInput,
                    amountMinor: blurAmountMinor
                  });
                } else {
                  onChange({ amountInput: formattedAmountInput });
                }
              }}
            />
            <TotalsVisibilityToggle className="totals-visibility-toggle--form" />
          </div>
        </label>
        <label>
          <span>{entriesMessages.editType}</span>
          <ResponsiveSelect
            className={`table-edit-input ${typeToneClass}`}
            title={entriesMessages.editType}
            value={entry.entryType}
            options={getEntryTypeOptions(entry, { bankFactsLocked })}
            onValueChange={(nextEntryType) => {
              onChange({
                entryType: nextEntryType,
                categoryName: nextEntryType === "transfer"
                  ? "Transfer"
                  : entry.categoryName === "Transfer"
                    ? "Other"
                    : entry.categoryName,
                transferDirection: nextEntryType === "transfer" ? getTransferDirectionForTypeSwitch(entry, { bankFactsLocked }) : undefined
              });
            }}
          />
        </label>
        {entry.entryType === "transfer" ? (
          <label>
            <span>{entriesMessages.editTransferDirection}</span>
            <ResponsiveSelect
              className="table-edit-input"
              title={entriesMessages.editTransferDirection}
              value={entry.transferDirection ?? "out"}
              disabled={bankFactsLocked}
              options={[
                { value: "out", label: "Transfer out" },
                { value: "in", label: "Transfer in" }
              ]}
              onValueChange={(nextValue) => onChange({ transferDirection: nextValue })}
            />
          </label>
        ) : null}
        {transferTools}
        {entry.ownershipType === "shared" && splitPercentValue != null ? (
          <label>
            <span>{entriesMessages.editSplit}</span>
          <input
            className="table-edit-input table-edit-input-money"
            type="number"
            min="0"
            max="100"
            value={splitPercentValue}
            enterKeyHint="done"
            onMouseDown={selectAllOnFocus}
            onFocus={selectAllOnFocus}
              onChange={(event) => onSplitPercentChange(Number(event.target.value))}
            />
          </label>
        ) : null}
      </div>
      <div className="entry-writing-grid">
        <label>
          <span>{entriesMessages.editDescription}</span>
          <textarea
            className="table-edit-input table-edit-textarea"
            value={entry.description}
            readOnly={bankFactsLocked}
            enterKeyHint="done"
            onChange={(event) => onChange({ description: event.target.value })}
            rows={3}
          />
          <LimitHint size={entry.description.length} max={ENTRY_DESCRIPTION_MAX} over={limitsCopy.descriptionTooLong} />
        </label>
        <label>
          <span>{entriesMessages.editNote}</span>
          <textarea
            className="table-edit-input table-edit-textarea"
            value={entry.note ?? ""}
            enterKeyHint="done"
            onChange={(event) => onChange({ note: event.target.value })}
            rows={3}
          />
          <LimitHint size={(entry.note ?? "").length} max={ENTRY_NOTE_MAX} over={limitsCopy.noteTooLong} />
        </label>
      </div>
    </>
  );
}

// Transfer matching is row-editing behavior, but it lives beside the editor
// fields so the main entries panel does not carry the nested dialog markup.
export function EntryTransferTools({
  entry,
  categoryOptions,
  transferCandidates,
  transferDialogEntryId,
  transferSettlementDrafts,
  linkingTransferEntryId,
  settlingTransferEntryId,
  refreshingTransferCandidatesEntryId,
  rankingTransferCandidatesEntryId = undefined,
  transferAiScores = {},
  transferCandidatesError = "",
  onEnsureSettlementDraft,
  onTransferDialogEntryChange,
  onSettlementDraftChange,
  onRefreshCandidates,
  onRankCandidates = undefined,
  onLinkCandidate,
  onSettleTransfer,
  trigger = null,
  showLabel = true
}) {
  const [expandedCandidateId, setExpandedCandidateId] = useState(null);
  const [openRow, setOpenRow] = useState(null);
  const isSheet = useIsMobileLayout();

  if (entry.entryType !== "transfer") {
    return null;
  }

  const isOpen = transferDialogEntryId === entry.id;
  const isLinkedTransfer = Boolean(entry.linkedTransfer);
  const isRefreshingCandidates = refreshingTransferCandidatesEntryId === entry.id;
  const isRankingCandidates = rankingTransferCandidatesEntryId === entry.id;
  const entryWalletLabel = entry.accountOwnerLabel
    ? `${entry.accountName} - ${entry.accountOwnerLabel}`
    : entry.accountName;
  const entrySignedAmountMinor = entry.transferDirection === "out"
    ? -Math.abs(entry.amountMinor)
    : Math.abs(entry.amountMinor);
  const wallets = entryService.getTransferWallets(entry);
  const settlementCategories = categoryOptions.filter((option) => option !== "Transfer").map((option) => ({ value: option, label: option }));
  const settlementDraft = transferSettlementDrafts[entry.id];

  function openDialog() {
    onEnsureSettlementDraft(entry);
    onTransferDialogEntryChange(entry.id);
    setExpandedCandidateId(null);
    void onRefreshCandidates?.(entry);
  }

  function closeDialog() {
    setExpandedCandidateId(null);
    setOpenRow(null);
    onTransferDialogEntryChange((current) => current === entry.id ? null : current);
  }

  const openTrigger = trigger ?? <button type="button" className="subtle-action">Manage transfer</button>;
  const rowOpenProps = (key) => ({ open: openRow === key, onOpenChange: (open) => setOpenRow(open ? key : null) });

  return (
    <div className="entry-edit-transfer-helper">
      {showLabel ? <span>Transfer match</span> : null}
      {cloneElement(openTrigger, {
        "aria-haspopup": "dialog",
        "aria-expanded": isOpen,
        onClick: (event) => {
          openTrigger.props.onClick?.(event);
          openDialog();
        }
      })}
      {isOpen ? (
        <SheetDialog
          wide
          className="transfer-match-dialog"
          title="Transfer details"
          description={isLinkedTransfer
            ? "Review, relink, or break this matched transfer pair."
            : "This row is marked as a transfer and still needs a matching wallet row."}
          closeLabel="Close transfer manager"
          lead={(
            <LeadCard
              className="sheet-dialog-lead"
              category={{ icon: ArrowLeftRight }}
              title={entry.description}
              subtitle={formatService.formatDateOnly(entry.date)}
              amount={formatService.money(entrySignedAmountMinor)}
              chips={(
                <>
                  <MetaChip tone={isLinkedTransfer ? "mint" : "butter"}>{isLinkedTransfer ? "Matched" : "Needs a match"}</MetaChip>
                  <MetaChip>{entry.transferDirection === "in" ? "Transfer in" : "Transfer out"}</MetaChip>
                </>
              )}
            >
              {entry.note ? <p className="lsd-note">{entry.note}</p> : null}
            </LeadCard>
          )}
          quietLabel={null}
          destructive={(
            <button
              type="button"
              className="lsd-quiet is-danger"
              disabled={settlingTransferEntryId === entry.id}
              onClick={() => void onSettleTransfer(entry)}
            >
              {isLinkedTransfer ? "Break connection" : "Convert entry"}
            </button>
          )}
          primaryLabel="Done"
          onSubmit={closeDialog}
          onClose={closeDialog}
        >
          <DetailRows label="Wallets">
            <DetailRow readOnly label="From wallet" value={wallets.fromWalletName} />
            <DetailRow readOnly label="To wallet" value={wallets.toWalletName} />
            <DetailRow readOnly label="This entry" value={entryWalletLabel} />
          </DetailRows>
          <section className="transfer-match-section transfer-match-candidates">
            <h4>{isLinkedTransfer ? "Exact matches" : "Find matching side"}</h4>
            <div className="transfer-match-section-head">
              <span className="transfer-match-label">
                {isLinkedTransfer ? "Potential exact matches" : "Potential rows with the same amount in another wallet"}
              </span>
              <div className="transfer-match-tools">
                <button
                  type="button"
                  className="lsd-quiet"
                  disabled={isRefreshingCandidates}
                  onClick={() => void onRefreshCandidates?.(entry)}
                >
                  {isRefreshingCandidates ? "Checking..." : "Recheck matches"}
                </button>
                {onRankCandidates ? (
                  <button
                    type="button"
                    className="lsd-quiet"
                    disabled={isRankingCandidates || !transferCandidates.length}
                    onClick={() => void onRankCandidates(entry)}
                  >
                    {isRankingCandidates ? "Ranking..." : "Rank descriptions"}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="transfer-match-stack">
              {transferCandidatesError ? (
                <p className="transfer-match-empty">{transferCandidatesError}</p>
              ) : null}
              {transferCandidates.length ? transferCandidates.map((candidate) => {
                const isCurrentLink = entry.linkedTransfer?.transactionId === candidate.id;
                const candidateWalletLabel = candidate.accountOwnerLabel
                  ? `${candidate.accountName} - ${candidate.accountOwnerLabel}`
                  : candidate.accountName;
                const candidateSignedAmountMinor = candidate.transferDirection === "out"
                  ? -Math.abs(candidate.amountMinor)
                  : Math.abs(candidate.amountMinor);
                const isExpanded = expandedCandidateId === candidate.id;
                return (
                  <div key={candidate.id} className="transfer-match-card">
                    <button
                      type="button"
                      className="transfer-match-card-toggle"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedCandidateId((current) => current === candidate.id ? null : candidate.id)}
                    >
                      <div className="transfer-match-card-body">
                        <strong>{candidateWalletLabel}</strong>
                        <p>{formatService.formatDateOnly(candidate.date)} • {candidate.description}</p>
                        {typeof transferAiScores[candidate.id] === "number" ? (
                          <p className="transfer-match-label">Optional description similarity: {transferAiScores[candidate.id]}%</p>
                        ) : null}
                        {isExpanded ? (
                          <div className="transfer-match-detail-grid">
                            <span>
                              <span className="transfer-match-label">Amount</span>
                              <strong>{formatService.money(candidateSignedAmountMinor)}</strong>
                            </span>
                            <span>
                              <span className="transfer-match-label">Direction</span>
                              <strong>{candidate.transferDirection === "in" ? "Transfer in" : "Transfer out"}</strong>
                            </span>
                            <span>
                              <span className="transfer-match-label">Wallet</span>
                              <strong>{candidateWalletLabel}</strong>
                            </span>
                            <span>
                              <span className="transfer-match-label">Type</span>
                              <strong>{entryTypeLabel(candidate.entryType)}</strong>
                            </span>
                          </div>
                        ) : null}
                        {isExpanded && candidate.note ? (
                          <p className="transfer-match-detail-note">{candidate.note}</p>
                        ) : null}
                      </div>
                      <span className="transfer-match-detail-toggle">
                        {isExpanded ? "Hide details" : "View details"}
                      </span>
                    </button>
                    {isCurrentLink ? (
                      <span className="entry-chip entry-chip-transfer">Current match</span>
                    ) : (
                      <button
                        type="button"
                        className="lsd-quiet"
                        disabled={linkingTransferEntryId === entry.id}
                        onClick={() => void onLinkCandidate(entry, candidate)}
                      >
                        Use match
                      </button>
                    )}
                  </div>
                );
              }) : (
                <p className="transfer-match-empty">
                  {isLinkedTransfer
                    ? "No exact amount match found in another wallet for this month."
                    : "No matching row exists yet. Import or add the other side of this transfer, then link it here."}
                </p>
              )}
            </div>
          </section>
          <section className="transfer-match-section transfer-settlement">
            <h4>{isLinkedTransfer ? "Break connection" : "Not a transfer?"}</h4>
            <span className="transfer-match-label">
              {isLinkedTransfer ? "Break connection and convert both sides" : "Convert this unmatched transfer into a regular entry"}
            </span>
            <DetailRows label={isLinkedTransfer ? "Break connection" : "Not a transfer?"}>
              <PickerRow
                isSheet={isSheet}
                rowKey="current-category"
                label="This entry becomes"
                valueLabel={settlementDraft?.currentCategoryName ?? "Other"}
                value={settlementDraft?.currentCategoryName ?? "Other"}
                options={settlementCategories}
                categoryPick={{ description: entry.description }}
                onValueChange={(currentCategoryName) => onSettlementDraftChange(entry.id, { currentCategoryName })}
                {...rowOpenProps("current-category")}
              />
              {entry.linkedTransfer ? (
                <PickerRow
                  isSheet={isSheet}
                  rowKey="counterpart-category"
                  label="Counterpart becomes"
                  valueLabel={settlementDraft?.counterpartCategoryName ?? "Other"}
                  value={settlementDraft?.counterpartCategoryName ?? "Other"}
                  options={settlementCategories}
                  categoryPick={{ description: entry.description }}
                  onValueChange={(counterpartCategoryName) => onSettlementDraftChange(entry.id, { counterpartCategoryName })}
                  {...rowOpenProps("counterpart-category")}
                />
              ) : null}
            </DetailRows>
            <p className="transfer-match-empty">
              {isLinkedTransfer
                ? "This removes the transfer link for both sides so you do not leave the counterpart behind as a transfer."
                : "Use this only if the import classified the row as a transfer but it is actually normal income or spending."}
            </p>
          </section>
        </SheetDialog>
      ) : null}
    </div>
  );
}
