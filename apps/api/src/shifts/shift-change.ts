/**
 * What a shift edit changed, computed once in `ShiftsService.updateInTx` and passed to both the
 * offer and the trade lifecycles.
 */
export interface ShiftChange {
  timesOrSkillsChanged: boolean;
  assigneeChanged: boolean;
  newStartAt: Date;
}
