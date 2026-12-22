/**
 * Thrown by an evaluator when the evaluation budget is used up. A strategy that is stopped this
 * way keeps the best configuration it had accepted so far.
 */
export class BudgetExhausted extends Error {
  constructor() {
    super("evaluation budget exhausted");
    this.name = "BudgetExhausted";
  }
}
