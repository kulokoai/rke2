"use client";

import type { QueryFiltersInput } from "@/lib/query/advancedFilters";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@/components/ui/tooltip";

const TERM_SYNTAX_HELP =
  "Separate terms with commas — spaces right after a comma are ignored. " +
  "Words before a comma count as ONE term and must match as an exact phrase " +
  "(e.g. \u201Cq4 report, invoice\u201D matches names containing \u201Cq4 report\u201D OR \u201Cinvoice\u201D). " +
  "Matching is case-insensitive and matches partial words.";

// CHT-05: the appliance knows only when a file was ADDED (registered), not when
// it was originally written or edited. The old "File created" / "File edited"
// ranges filtered on that same registration time under misleading labels, so
// only the one honest range is offered. The created/modified request fields
// stay in the state and the request shape for when ingest captures them.
const ADDED_HELP =
  "When the file was added to Kuloko — not when it was originally written or " +
  "last edited, which Kuloko does not record. Leave either side empty for an " +
  "open-ended range.";

// WP-V3a: photo capture time, read from the photo itself (or entered by the
// uploader). Honest about its three limits: camera clock, photos only, and
// photos with no recorded time never match.
const CAPTURED_HELP =
  "When the photo was taken, by the camera's own clock (corrected if the uploader " +
  "entered a clock correction). Setting this searches photos only, and photos with " +
  "no recorded time are left out. Leave either side empty for an open-ended range.";

function FieldLabel({ text, help }: { text: string; help: string }) {
  return (
    <span className="advancedFieldLabel">
      {text}
      <Tooltip delayDuration={150}>
        <TooltipTrigger asChild>
          <button type="button" className="advancedHelpDot" aria-label={`Help for ${text}`}>
            ?
          </button>
        </TooltipTrigger>
        <TooltipContent className="advancedTooltipContent" side="top" align="start">
          {help}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}

function DateRangeField({
  label,
  help,
  fromValue,
  toValue,
  onFromChange,
  onToChange,
  disabled,
  inputType = "date"
}: {
  label: string;
  help: string;
  fromValue: string;
  toValue: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  disabled?: boolean;
  inputType?: "date" | "datetime-local";
}) {
  return (
    <div className="advancedField">
      <FieldLabel text={label} help={help} />
      <div className="advancedDateRange">
        <input
          type={inputType}
          value={fromValue}
          max={toValue || undefined}
          disabled={disabled}
          aria-label={`${label} from`}
          onChange={(event) => onFromChange(event.target.value)}
        />
        <span className="advancedDateRangeSep">to</span>
        <input
          type={inputType}
          value={toValue}
          min={fromValue || undefined}
          disabled={disabled}
          aria-label={`${label} to`}
          onChange={(event) => onToChange(event.target.value)}
        />
      </div>
    </div>
  );
}

export interface AdvancedFilterState {
  filenames: string;
  contents: string;
  createdFrom: string;
  createdTo: string;
  modifiedFrom: string;
  modifiedTo: string;
  ingestedFrom: string;
  ingestedTo: string;
  capturedFrom: string;
  capturedTo: string;
}

export const EMPTY_ADVANCED_FILTERS: AdvancedFilterState = {
  filenames: "",
  contents: "",
  createdFrom: "",
  createdTo: "",
  modifiedFrom: "",
  modifiedTo: "",
  ingestedFrom: "",
  ingestedTo: "",
  capturedFrom: "",
  capturedTo: ""
};

export function advancedFiltersToRequest(state: AdvancedFilterState): QueryFiltersInput | undefined {
  const filters: QueryFiltersInput = {};
  if (state.filenames.trim()) filters.filenames = state.filenames.trim();
  if (state.contents.trim()) filters.contents = state.contents.trim();
  if (state.createdFrom) filters.created_from = state.createdFrom;
  if (state.createdTo) filters.created_to = state.createdTo;
  if (state.modifiedFrom) filters.modified_from = state.modifiedFrom;
  if (state.modifiedTo) filters.modified_to = state.modifiedTo;
  if (state.ingestedFrom) filters.ingested_from = state.ingestedFrom;
  if (state.ingestedTo) filters.ingested_to = state.ingestedTo;
  if (state.capturedFrom) filters.captured_from = state.capturedFrom;
  if (state.capturedTo) filters.captured_to = state.capturedTo;
  return Object.keys(filters).length > 0 ? filters : undefined;
}

export function countActiveAdvancedFilters(state: AdvancedFilterState): number {
  let count = 0;
  if (state.filenames.trim()) count += 1;
  if (state.contents.trim()) count += 1;
  if (state.createdFrom || state.createdTo) count += 1;
  if (state.modifiedFrom || state.modifiedTo) count += 1;
  if (state.ingestedFrom || state.ingestedTo) count += 1;
  if (state.capturedFrom || state.capturedTo) count += 1;
  return count;
}

export function AdvancedQueryPanel({
  filters,
  onFiltersChange,
  disabled
}: {
  filters: AdvancedFilterState;
  onFiltersChange: (next: AdvancedFilterState) => void;
  disabled?: boolean;
}) {
  const set = (patch: Partial<AdvancedFilterState>) => onFiltersChange({ ...filters, ...patch });
  const activeCount = countActiveAdvancedFilters(filters);

  return (
    <TooltipProvider>
      <div className="advancedQueryPanel" role="group" aria-label="Advanced query options">
        <div className="advancedRow">
          <div className="advancedField advancedFieldWide">
            <FieldLabel
              text="Filenames"
              help={`Only files whose NAME contains at least one of these terms are considered. ${TERM_SYNTAX_HELP}`}
            />
            <input
              type="text"
              value={filters.filenames}
              disabled={disabled}
              placeholder="e.g. invoice, q4 report"
              onChange={(event) => set({ filenames: event.target.value })}
            />
          </div>
          <div className="advancedField advancedFieldWide">
            <FieldLabel
              text="Contents"
              help={`Only passages whose TEXT contains at least one of these terms are used to answer. ${TERM_SYNTAX_HELP}`}
            />
            <input
              type="text"
              value={filters.contents}
              disabled={disabled}
              placeholder="e.g. net revenue, churn rate"
              onChange={(event) => set({ contents: event.target.value })}
            />
          </div>
        </div>

        <div className="advancedRow">
          <DateRangeField
            label="Added to Kuloko between"
            help={ADDED_HELP}
            fromValue={filters.ingestedFrom}
            toValue={filters.ingestedTo}
            onFromChange={(value) => set({ ingestedFrom: value })}
            onToChange={(value) => set({ ingestedTo: value })}
            disabled={disabled}
          />
        </div>

        <div className="advancedRow">
          <DateRangeField
            label="Photo taken between"
            help={CAPTURED_HELP}
            fromValue={filters.capturedFrom}
            toValue={filters.capturedTo}
            onFromChange={(value) => set({ capturedFrom: value })}
            onToChange={(value) => set({ capturedTo: value })}
            disabled={disabled}
            inputType="datetime-local"
          />
        </div>

        <div className="advancedPanelFooter">
          <span className="mutedText smallText">
            {activeCount === 0
              ? "No filters set — the whole knowledge base is searched."
              : `${activeCount} filter${activeCount === 1 ? "" : "s"} will apply to this question.`}
          </span>
          {activeCount > 0 ? (
            <button
              type="button"
              className="advancedClearButton"
              disabled={disabled}
              onClick={() => onFiltersChange(EMPTY_ADVANCED_FILTERS)}
            >
              Clear filters
            </button>
          ) : null}
        </div>
      </div>
    </TooltipProvider>
  );
}
