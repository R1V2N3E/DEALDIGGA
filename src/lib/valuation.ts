/**
 * Deal math for the valuation toolkit. Pure functions, no I/O.
 * Simplified acquisition model: price = profit x multiple, funded by a mix of
 * bank debt, a seller note and equity; exit after `holdYears` at `exitMultiple`.
 */

export interface DealInputs {
  /** Sustainable yearly profit used as the valuation basis (EUR). */
  profit: number;
  multiple: number;
  /** Fractions of the price, should sum to <= 1; remainder is equity. */
  bankDebtPct: number;
  sellerNotePct: number;
  bankInterestRate: number; // e.g. 0.065
  sellerNoteInterestRate: number; // e.g. 0.04
  amortYears: number;
  holdYears: number;
  exitMultiple: number;
  profitGrowthRate: number; // e.g. 0.02
}

export interface DealOutputs {
  price: number;
  bankDebt: number;
  sellerNote: number;
  equity: number;
  /** Year-1 combined debt service (annuity on bank debt + interest-only seller note). */
  annualDebtService: number;
  /** Year-1 profit / debt service. */
  dscr: number;
  /** Year-1 free cash after debt service, relative to equity. */
  cashOnCashReturn: number;
  exitProfit: number;
  exitValue: number;
  remainingDebtAtExit: number;
  equityAtExit: number;
  moic: number;
  irr: number | null;
}

function annuityPayment(principal: number, rate: number, years: number): number {
  if (principal <= 0 || years <= 0) return 0;
  if (rate === 0) return principal / years;
  const q = Math.pow(1 + rate, years);
  return (principal * rate * q) / (q - 1);
}

function remainingPrincipal(principal: number, rate: number, years: number, after: number): number {
  if (principal <= 0) return 0;
  const pay = annuityPayment(principal, rate, years);
  let balance = principal;
  for (let y = 0; y < Math.min(after, years); y++) {
    balance = balance * (1 + rate) - pay;
  }
  return Math.max(0, balance);
}

/** IRR via bisection over yearly cash flows (cf[0] negative). */
export function irr(cashFlows: number[]): number | null {
  const npv = (rate: number) =>
    cashFlows.reduce((acc, cf, t) => acc + cf / Math.pow(1 + rate, t), 0);
  let lo = -0.95;
  let hi = 10;
  let fLo = npv(lo);
  const fHi = npv(hi);
  if (Number.isNaN(fLo) || Number.isNaN(fHi) || fLo * fHi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-7) return mid;
    if (fLo * fMid < 0) {
      hi = mid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}

export function computeDeal(inputs: DealInputs): DealOutputs {
  const price = inputs.profit * inputs.multiple;
  const bankDebt = price * inputs.bankDebtPct;
  const sellerNote = price * inputs.sellerNotePct;
  const equity = Math.max(0, price - bankDebt - sellerNote);

  const bankPayment = annuityPayment(bankDebt, inputs.bankInterestRate, inputs.amortYears);
  const sellerInterest = sellerNote * inputs.sellerNoteInterestRate;
  const annualDebtService = bankPayment + sellerInterest;

  const cashFlows: number[] = [-equity];
  let profit = inputs.profit;
  for (let year = 1; year <= inputs.holdYears; year++) {
    profit = profit * (1 + inputs.profitGrowthRate);
    let cf = profit - bankPayment - sellerInterest;
    if (year === inputs.holdYears) {
      const exitValue = profit * inputs.exitMultiple;
      const remainingBank = remainingPrincipal(
        bankDebt,
        inputs.bankInterestRate,
        inputs.amortYears,
        inputs.holdYears,
      );
      // Seller note assumed interest-only, repaid as a bullet at exit.
      cf += exitValue - remainingBank - sellerNote;
    }
    cashFlows.push(cf);
  }

  const exitProfit = inputs.profit * Math.pow(1 + inputs.profitGrowthRate, inputs.holdYears);
  const exitValue = exitProfit * inputs.exitMultiple;
  const remainingDebtAtExit =
    remainingPrincipal(bankDebt, inputs.bankInterestRate, inputs.amortYears, inputs.holdYears) +
    sellerNote;
  const equityAtExit = exitValue - remainingDebtAtExit;

  const interimCash = cashFlows
    .slice(1, -1)
    .reduce((a, b) => a + Math.max(0, b), 0);
  const lastCf = cashFlows[cashFlows.length - 1] ?? 0;
  const totalReturned = interimCash + lastCf;
  const yearOneCash = inputs.profit * (1 + inputs.profitGrowthRate) - annualDebtService;

  return {
    price,
    bankDebt,
    sellerNote,
    equity,
    annualDebtService,
    dscr: annualDebtService > 0 ? (inputs.profit * (1 + inputs.profitGrowthRate)) / annualDebtService : Infinity,
    cashOnCashReturn: equity > 0 ? yearOneCash / equity : Infinity,
    exitProfit,
    exitValue,
    remainingDebtAtExit,
    equityAtExit,
    moic: equity > 0 ? totalReturned / equity : Infinity,
    irr: irr(cashFlows),
  };
}

export const DEFAULT_DEAL_ASSUMPTIONS: Omit<DealInputs, "profit" | "multiple"> = {
  bankDebtPct: 0.5,
  sellerNotePct: 0.2,
  bankInterestRate: 0.065,
  sellerNoteInterestRate: 0.04,
  amortYears: 7,
  holdYears: 5,
  exitMultiple: 4.5,
  profitGrowthRate: 0.02,
};
