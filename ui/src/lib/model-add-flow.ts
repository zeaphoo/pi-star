import type { ModelSetupSummary } from "./model-setup";
import type { ProviderRegionPreference } from "./provider-catalog";

/**
 * Pure state machine for the in-panel "Add model service" view.
 *
 * choose -> auth (when the provider needs it) -> connecting -> done | error.
 * Leaving the view keeps the search text, region preference, selected segment
 * and scroll position in memory only; nothing is written to storage.
 */

export type AddFlowSegment = "recommended" | "local" | "custom";
export type AddFlowStep = "choose" | "auth" | "connecting" | "done" | "error";
export type AddFlowAuthType = "oauth" | "apikey" | "local" | "custom";

export interface AddFlowSelection {
  providerId: string;
  providerName: string;
  authType: AddFlowAuthType;
}

export interface AddFlowState {
  step: AddFlowStep;
  segment: AddFlowSegment;
  /** Search text in the recommended/all-services view; kept while the view is left. */
  query: string;
  regionPreference: ProviderRegionPreference;
  /** Tier 3: every service is shown. */
  showAll: boolean;
  /** Tier 2: the first "more" batch is shown alongside the recommended cards. */
  revealedMore: boolean;
  selection: AddFlowSelection | null;
  summary: ModelSetupSummary | null;
  error: string | null;
  /** In-memory scroll position of the add view, restored when it reopens. */
  scrollTop: number;
}

export type AddFlowEvent =
  | { type: "open"; segment?: AddFlowSegment }
  | { type: "segment"; segment: AddFlowSegment }
  | { type: "query"; query: string }
  | { type: "region"; preference: ProviderRegionPreference }
  | { type: "open-more" }
  | { type: "open-all" }
  | { type: "close-more" }
  | { type: "scroll"; scrollTop: number }
  | { type: "select-auth"; providerId: string; providerName: string; authType: AddFlowAuthType }
  | { type: "begin-connect"; providerId?: string; providerName?: string; authType?: AddFlowAuthType }
  | { type: "connected"; summary: ModelSetupSummary }
  | { type: "failed"; message: string }
  | { type: "retry-connect" }
  | { type: "leave" };

export type AddFlowExit = "overview" | "return" | null;

export interface AddFlowBackResult {
  state: AddFlowState;
  exitTo: AddFlowExit;
}

/** Default segment for an entry point: recommended when available, else local. */
export function defaultAddSegmentForView(hasAvailableRecommendations: boolean): AddFlowSegment {
  return hasAvailableRecommendations ? "recommended" : "local";
}

export function createAddFlowState(regionPreference: ProviderRegionPreference = "auto"): AddFlowState {
  return {
    step: "choose",
    segment: "recommended",
    query: "",
    regionPreference,
    showAll: false,
    revealedMore: false,
    selection: null,
    summary: null,
    error: null,
    scrollTop: 0,
  };
}

/** Leave the flow (back to the overview/advanced editor) while keeping remembered UI state. */
export function leaveAddFlow(state: AddFlowState): AddFlowState {
  return {
    ...state,
    step: "choose",
    segment: "recommended",
    showAll: false,
    revealedMore: false,
    selection: null,
    summary: null,
    error: null,
  };
}

/** Open the add view at its default "recommended" segment, retaining search/region/scroll memory. */
export function openAddFlow(state: AddFlowState, segment: AddFlowSegment = "recommended"): AddFlowState {
  return {
    ...leaveAddFlow(state),
    segment,
  };
}

export function reduceAddFlow(state: AddFlowState, event: AddFlowEvent): AddFlowState {
  switch (event.type) {
    case "open":
      return openAddFlow(state, event.segment);
    case "segment":
      return { ...state, segment: event.segment };
    case "query":
      return { ...state, query: event.query };
    case "region":
      return { ...state, regionPreference: event.preference };
    case "open-more":
      return { ...state, revealedMore: true };
    case "open-all":
      return { ...state, revealedMore: false, showAll: true };
    case "close-more":
      return { ...state, revealedMore: false, showAll: false };
    case "scroll":
      return { ...state, scrollTop: Math.max(0, event.scrollTop) };
    case "select-auth":
      return {
        ...state,
        step: "auth",
        selection: {
          providerId: event.providerId,
          providerName: event.providerName,
          authType: event.authType,
        },
        summary: null,
        error: null,
      };
    case "begin-connect": {
      if (!state.selection && !event.providerId) return state;
      const providerId = event.providerId ?? state.selection?.providerId;
      const providerName = event.providerName ?? state.selection?.providerName ?? providerId;
      if (!providerId || !providerName) return state;
      const sameSelection = state.selection?.providerId === providerId;
      const authType = event.authType
        ?? (sameSelection ? state.selection!.authType : "apikey");
      return {
        ...state,
        step: "connecting",
        selection: {
          providerId,
          providerName,
          authType,
        },
        summary: null,
        error: null,
      };
    }
    case "connected":
      return {
        ...state,
        step: "done",
        summary: event.summary,
        error: null,
      };
    case "failed":
      return {
        ...state,
        step: "error",
        summary: null,
        error: event.message,
      };
    case "retry-connect":
      if (!state.selection && !state.summary) return state;
      return {
        ...state,
        step: "connecting",
        summary: null,
        error: null,
      };
    case "leave":
      return leaveAddFlow(state);
  }
}

/**
 * Step back one level: done -> overview; error/connecting -> auth or choose;
 * auth -> choose; choose in the all-services view -> recommended; choose ->
 * leave the add view. Search, region and scroll memory survive every step.
 */
export function backAddFlow(state: AddFlowState): AddFlowBackResult {
  switch (state.step) {
    case "done":
      return { state: leaveAddFlow(state), exitTo: "overview" };
    case "error":
    case "connecting": {
      const returnsToAuth = state.selection?.authType === "oauth"
        || state.selection?.authType === "apikey";
      return {
        state: {
          ...state,
          step: returnsToAuth ? "auth" : "choose",
          summary: null,
          error: null,
        },
        exitTo: null,
      };
    }
    case "auth":
      return {
        state: {
          ...state,
          step: "choose",
          selection: null,
          summary: null,
          error: null,
        },
        exitTo: null,
      };
    case "choose":
      if (state.showAll) {
        return { state: { ...state, showAll: false }, exitTo: null };
      }
      if (state.revealedMore) {
        return { state: { ...state, revealedMore: false }, exitTo: null };
      }
      return { state: leaveAddFlow(state), exitTo: "return" };
  }
}
