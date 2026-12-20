//! Flat colon-delimited account paths, account types, and starter chart templates.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::error::FinncaError;

/// Maximum segment depth permitted for flat account paths.
pub const MAX_ACCOUNT_PATH_DEPTH: usize = 8;

/// Fundamental double-entry account classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum AccountType {
    /// Resource owned by the entity (`Assets:...`).
    Asset,
    /// Obligation owed to external parties (`Liabilities:...`).
    Liability,
    /// Net residual interest (`Equity:...`).
    Equity,
    /// Revenue and inflow categories (`Income:...`).
    Income,
    /// Costs and outflow categories (`Expenses:...`).
    Expense,
    /// Currency exchange and conversion bridge accounts (`Trading:...`).
    Trading,
}

impl AccountType {
    /// Returns the canonical root path prefix for this account type.
    #[must_use]
    pub const fn root_prefix(self) -> &'static str {
        match self {
            Self::Asset => "Assets",
            Self::Liability => "Liabilities",
            Self::Equity => "Equity",
            Self::Income => "Income",
            Self::Expense => "Expenses",
            Self::Trading => "Trading",
        }
    }

    /// Returns whether accounts of this type require a single fixed currency.
    #[must_use]
    pub const fn is_single_currency_required(self) -> bool {
        matches!(self, Self::Asset | Self::Liability)
    }

    /// Resolves an [`AccountType`] from an exact canonical root segment.
    #[must_use]
    pub fn from_root_segment(seg: &str) -> Option<Self> {
        match seg {
            "Assets" => Some(Self::Asset),
            "Liabilities" => Some(Self::Liability),
            "Equity" => Some(Self::Equity),
            "Income" => Some(Self::Income),
            "Expenses" => Some(Self::Expense),
            "Trading" => Some(Self::Trading),
            _ => None,
        }
    }
}

/// Validated flat colon-delimited account path (`Root:Segment:...`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountPath {
    raw: String,
    account_type: AccountType,
}

impl AccountPath {
    /// Parses and validates a colon-delimited account path string.
    ///
    /// # Errors
    ///
    /// Returns [`FinncaError::InvalidAccountPath`] if formatting, root segment, whitespace,
    /// control character, or segment depth rules are violated.
    pub fn parse(raw: &str) -> Result<Self, FinncaError> {
        let invalid = |reason: &str| FinncaError::InvalidAccountPath {
            path: raw.to_string(),
            reason: reason.to_string(),
        };

        if raw.is_empty() {
            return Err(invalid("account path cannot be empty"));
        }
        if raw != raw.trim() {
            return Err(invalid(
                "account path cannot have leading or trailing whitespace",
            ));
        }
        if raw.starts_with(':') || raw.ends_with(':') {
            return Err(invalid("account path cannot start or end with ':'"));
        }

        let segments: Vec<&str> = raw.split(':').collect();
        if segments.len() < 2 {
            return Err(invalid(
                "account path must contain a root segment and at least one sub-account",
            ));
        }
        if segments.len() > MAX_ACCOUNT_PATH_DEPTH {
            return Err(invalid("account path cannot exceed 8 segments"));
        }

        for segment in &segments {
            if segment.is_empty() {
                return Err(invalid("account path cannot contain empty segments"));
            }
            if *segment != segment.trim() {
                return Err(invalid(
                    "account path segments cannot have leading or trailing whitespace",
                ));
            }
            if segment.chars().any(char::is_control) {
                return Err(invalid(
                    "account path segments cannot contain control characters",
                ));
            }
        }

        let Some(account_type) = AccountType::from_root_segment(segments[0]) else {
            return Err(FinncaError::InvalidAccountPath {
                path: raw.to_string(),
                reason: format!("unknown root segment '{}'", segments[0]),
            });
        };

        Ok(Self {
            raw: raw.to_string(),
            account_type,
        })
    }

    /// Returns the validated account path string slice.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.raw
    }

    /// Returns the lowercase canonical key for case-insensitive uniqueness checks.
    #[must_use]
    pub fn canonical_key(&self) -> String {
        self.raw.to_lowercase()
    }

    /// Returns the root [`AccountType`] derived from the first segment.
    #[must_use]
    pub const fn account_type(&self) -> AccountType {
        self.account_type
    }

    /// Splits the path into its individual colon-separated segments.
    #[must_use]
    pub fn segments(&self) -> Vec<&str> {
        self.raw.split(':').collect()
    }

    /// Returns `true` if this path equals `prefix` or starts with `"{prefix}:"`.
    #[must_use]
    pub fn matches_prefix(&self, prefix: &str) -> bool {
        if self.raw == prefix {
            return true;
        }
        self.raw
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with(':'))
    }
}

impl fmt::Display for AccountPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.raw)
    }
}

impl FromStr for AccountPath {
    type Err = FinncaError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

/// Optional chart-of-accounts template chosen during vault initialization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub enum StarterTemplate {
    /// Universal 29-account double-entry chart suited for personal, freelance, investment, and business books.
    #[serde(alias = "MinimalStarter")]
    StandardUniversal,
    /// Blank ledger with zero user accounts.
    EmptyLedger,
}

/// Specification for an account created from a [`StarterTemplate`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StarterAccountSpec {
    /// Validated colon-delimited account path.
    pub path: String,
    /// Classification of the account.
    pub account_type: AccountType,
    /// Fixed currency code when single-currency is required, or `None` for multi-currency.
    pub currency_code: Option<String>,
    /// Short English description of the account purpose.
    pub description: String,
}

const UNIVERSAL_STARTER_CATALOG: &[(&str, AccountType, &str)] = &[
    // Assets (6)
    (
        "Assets:Cash",
        AccountType::Asset,
        "Cash on hand and petty cash",
    ),
    (
        "Assets:Bank:Checking",
        AccountType::Asset,
        "Primary operational checking and daily bank account",
    ),
    (
        "Assets:Bank:Savings",
        AccountType::Asset,
        "Savings, emergency fund, and cash reserves",
    ),
    (
        "Assets:Wallet:Digital",
        AccountType::Asset,
        "E-wallets, payment processors, and online balances",
    ),
    (
        "Assets:Receivable",
        AccountType::Asset,
        "Money owed to you, reimbursements, and client invoices (A/R)",
    ),
    (
        "Assets:Investments",
        AccountType::Asset,
        "Stocks, funds, bonds, precious metals, and long-term assets",
    ),
    // Liabilities (4)
    (
        "Liabilities:Credit-Card",
        AccountType::Liability,
        "Credit card balances and revolving credit lines",
    ),
    (
        "Liabilities:Payable",
        AccountType::Liability,
        "Unpaid bills, vendor invoices, and short-term obligations (A/P)",
    ),
    (
        "Liabilities:Tax-Payable",
        AccountType::Liability,
        "Tax reserves, VAT/sales tax collected, and taxes owed",
    ),
    (
        "Liabilities:Loans",
        AccountType::Liability,
        "Personal loans, mortgages, and business financing",
    ),
    // Equity (3)
    (
        "Equity:Opening-Balances",
        AccountType::Equity,
        "Opening balance equity offset",
    ),
    (
        "Equity:Capital",
        AccountType::Equity,
        "Owner contributions and paid-in capital",
    ),
    (
        "Equity:Drawings",
        AccountType::Equity,
        "Owner withdrawals and personal distributions",
    ),
    // Income (5)
    (
        "Income:Salary",
        AccountType::Income,
        "Employment wages, salary, and bonuses",
    ),
    (
        "Income:Business",
        AccountType::Income,
        "Freelance services, client retainers, and product sales",
    ),
    (
        "Income:Investments",
        AccountType::Income,
        "Interest, dividends, and realized capital gains",
    ),
    (
        "Income:Reimbursements",
        AccountType::Income,
        "Expense repayments, refunds, and rebates",
    ),
    (
        "Income:Other",
        AccountType::Income,
        "Gifts, grants, and miscellaneous income",
    ),
    // Expenses (11)
    (
        "Expenses:Housing",
        AccountType::Expense,
        "Rent, workspace, mortgage interest, and property upkeep",
    ),
    (
        "Expenses:Utilities",
        AccountType::Expense,
        "Electricity, water, internet, phone, and telecom",
    ),
    (
        "Expenses:Food",
        AccountType::Expense,
        "Groceries, dining, and team or client meals",
    ),
    (
        "Expenses:Transport",
        AccountType::Expense,
        "Fuel, transit, ride-share, and travel",
    ),
    (
        "Expenses:Health",
        AccountType::Expense,
        "Medical care, pharmacy, and insurance",
    ),
    (
        "Expenses:Software",
        AccountType::Expense,
        "Subscriptions, SaaS tools, domains, and cloud services",
    ),
    (
        "Expenses:Operations",
        AccountType::Expense,
        "Supplies, equipment, COGS/materials, and contractors",
    ),
    (
        "Expenses:Marketing",
        AccountType::Expense,
        "Advertising, promotion, and growth spend",
    ),
    (
        "Expenses:Finance",
        AccountType::Expense,
        "Bank fees, interest charges, and transfer or FX fees",
    ),
    (
        "Expenses:Tax",
        AccountType::Expense,
        "Income tax, business tax, and government levies",
    ),
    (
        "Expenses:General",
        AccountType::Expense,
        "Lifestyle, education, and miscellaneous expenses",
    ),
];

/// Generates starter account specifications for the chosen template and base currency.
#[must_use]
pub fn starter_accounts(template: StarterTemplate, base_currency: &str) -> Vec<StarterAccountSpec> {
    match template {
        StarterTemplate::EmptyLedger => Vec::new(),
        StarterTemplate::StandardUniversal => {
            let currency = base_currency.trim().to_ascii_uppercase();
            UNIVERSAL_STARTER_CATALOG
                .iter()
                .map(|&(path, account_type, description)| StarterAccountSpec {
                    path: path.to_string(),
                    account_type,
                    currency_code: account_type
                        .is_single_currency_required()
                        .then(|| currency.clone()),
                    description: description.to_string(),
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::error::FinncaError;

    use super::{AccountPath, AccountType, StarterAccountSpec, StarterTemplate, starter_accounts};

    fn assert_specta_type<T: specta::Type>() {}

    #[test]
    fn account_path_rejects_malformed_and_invalid_roots() {
        assert_specta_type::<AccountType>();
        assert_specta_type::<AccountPath>();

        let Ok(path) = AccountPath::parse("Assets:Bank:BCA") else {
            panic!("expected valid account path");
        };
        assert_eq!(path.as_str(), "Assets:Bank:BCA");
        assert_eq!(path.to_string(), "Assets:Bank:BCA");
        assert_eq!("Assets:Bank:BCA".parse::<AccountPath>(), Ok(path.clone()));
        assert_eq!(path.account_type(), AccountType::Asset);
        assert_eq!(path.segments(), vec!["Assets", "Bank", "BCA"]);
        assert_eq!(path.canonical_key(), "assets:bank:bca");
        assert!(path.matches_prefix("Assets:Bank"));
        assert!(path.matches_prefix("Assets:Bank:BCA"));
        assert!(!path.matches_prefix("Assets:Ban"));
        assert!(!path.matches_prefix(""));

        let Ok(depth8) = AccountPath::parse("Assets:A:B:C:D:E:F:G") else {
            panic!("expected depth-8 account path to succeed");
        };
        assert_eq!(depth8.segments().len(), 8);

        for invalid in [
            "",
            "Assets::Bank",
            ":Assets:Cash",
            "Assets:Cash:",
            "Random:Cash",
            "Assets",
            "assets:cash",
            "Assets: ",
            "Assets: Bank",
            "Assets:Cash\nBank",
            "Assets:A:B:C:D:E:F:G:H",
        ] {
            assert!(
                matches!(
                    AccountPath::parse(invalid),
                    Err(FinncaError::InvalidAccountPath { .. })
                ),
                "expected InvalidAccountPath for '{invalid}'"
            );
        }
    }

    #[test]
    fn starter_accounts_respects_template_choice() {
        use std::collections::HashSet;

        assert_specta_type::<StarterTemplate>();
        assert_specta_type::<StarterAccountSpec>();

        let universal = starter_accounts(StarterTemplate::StandardUniversal, "idr");
        assert_eq!(universal.len(), 29);

        let mut seen = HashSet::new();
        for spec in &universal {
            assert_ne!(spec.description, "");
            let Ok(parsed) = AccountPath::parse(&spec.path) else {
                panic!("starter account path '{}' failed validation", spec.path);
            };
            assert_eq!(parsed.account_type(), spec.account_type);
            assert!(
                seen.insert(parsed.canonical_key()),
                "duplicate starter account path '{}'",
                spec.path
            );
            if spec.account_type.is_single_currency_required() {
                assert_eq!(spec.currency_code.as_deref(), Some("IDR"));
            } else {
                assert_eq!(spec.currency_code, None);
            }
        }

        for required in [
            "Assets:Cash",
            "Assets:Bank:Checking",
            "Assets:Receivable",
            "Liabilities:Credit-Card",
            "Liabilities:Payable",
            "Equity:Opening-Balances",
            "Equity:Capital",
            "Income:Salary",
            "Income:Business",
            "Expenses:Operations",
            "Expenses:General",
        ] {
            assert!(
                universal.iter().any(|spec| spec.path == required),
                "missing expected universal starter account '{required}'"
            );
        }

        let empty = starter_accounts(StarterTemplate::EmptyLedger, "IDR");
        assert_eq!(empty, Vec::<StarterAccountSpec>::new());
    }

    #[test]
    fn account_type_single_currency_and_roots() {
        assert!(AccountType::Asset.is_single_currency_required());
        assert!(AccountType::Liability.is_single_currency_required());
        assert!(!AccountType::Equity.is_single_currency_required());
        assert!(!AccountType::Income.is_single_currency_required());
        assert!(!AccountType::Expense.is_single_currency_required());
        assert!(!AccountType::Trading.is_single_currency_required());

        for kind in [
            AccountType::Asset,
            AccountType::Liability,
            AccountType::Equity,
            AccountType::Income,
            AccountType::Expense,
            AccountType::Trading,
        ] {
            assert_eq!(
                AccountType::from_root_segment(kind.root_prefix()),
                Some(kind)
            );
        }
        assert_eq!(AccountType::from_root_segment("Other"), None);
    }
}
