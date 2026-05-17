/** Options collected from the dismiss popover (ADR-0014). */
export interface DismissOptions {
  /** Free-form reason; null when the operator skipped the textarea. */
  reason: string | null;
  /**
   * When true, also create a standing "block all from <company>" rule
   * (ADR-0014). The rule is created with the same reason, if any.
   */
  addStandingRule: boolean;
}
