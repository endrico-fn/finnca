//! Double-entry financial statements, overview telemetry, time-series analytics, and trial balance.

mod analytics;
mod engine;
mod overview;
mod statements;
mod types;

pub use analytics::*;
pub use overview::*;
pub use statements::*;
pub use types::*;

pub(super) use crate::repositories::{
    checked_add_i64, checked_neg_i64, checked_sub_i64, resolve_as_of_date,
};
use engine::{
    AccountAggregation, MAX_DAILY_GAPFILL_DAYS, ReportPostingRow, TOP_EXPENSE_PATHS_LIMIT,
    aggregate_pnl_accounts, build_breakdown_items, build_pnl_statement_lines,
    compute_asset_liability_snapshot, compute_liquid_cash_as_of, compute_period_months_decimal,
    compute_prior_period, convert_amount_or_track, convert_posting_historical,
    load_liquidity_accounts, load_postings_filtered, load_postings_in_range,
    sum_income_expense_range, validate_date_range,
};
