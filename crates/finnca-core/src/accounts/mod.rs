//! Flat colon-delimited account paths, account types, and starter chart templates.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::error::FinncaError;

/// Maximum segment depth permitted for flat account paths.
pub const MAX_ACCOUNT_PATH_DEPTH: usize = 8;

/// Fundamental double-entry account classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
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

    /// Returns whether accounts of this type may be classified as cash equivalents.
    #[must_use]
    pub const fn supports_cash_equivalent(self) -> bool {
        matches!(self, Self::Asset)
    }

    /// Infers default cash flow activity and cash-equivalent status from the type and path.
    ///
    /// Uses an IAS 7 allow-list for cash equivalents after normalizing hyphen/underscore
    /// separators so paths like `Assets:Accounts-Receivable`, `Assets:Fixed-Assets`,
    /// `Assets:Crypto:BTC`, and `Liabilities:Student-Loan` classify accurately.
    #[must_use]
    pub fn infer_classification(self, path: &str) -> AccountClassification {
        match self {
            Self::Asset => infer_asset_classification(path),
            Self::Liability => AccountClassification {
                cash_flow_activity: if path_has_keyword_token(
                    path,
                    &[
                        "loan",
                        "loans",
                        "mortgage",
                        "debt",
                        "note",
                        "notes",
                        "bond",
                        "bonds",
                        "lease",
                        "lineofcredit",
                    ],
                ) {
                    CashFlowActivity::Financing
                } else {
                    CashFlowActivity::Operating
                },
                is_cash_equivalent: false,
            },
            Self::Equity => AccountClassification {
                cash_flow_activity: CashFlowActivity::Financing,
                is_cash_equivalent: false,
            },
            Self::Income | Self::Expense | Self::Trading => AccountClassification {
                cash_flow_activity: CashFlowActivity::Operating,
                is_cash_equivalent: false,
            },
        }
    }
}

fn path_has_keyword_token(path: &str, keywords: &[&str]) -> bool {
    path.split(':').skip(1).any(|segment| {
        let lower = segment.to_ascii_lowercase();
        let compact: String = lower.chars().filter(char::is_ascii_alphanumeric).collect();
        if keywords.contains(&lower.as_str()) || keywords.contains(&compact.as_str()) {
            return true;
        }
        lower
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|tok| !tok.is_empty())
            .any(|tok| keywords.contains(&tok))
    })
}

fn path_has_cash_suffix(path: &str) -> bool {
    path.split(':').skip(1).any(|segment| {
        let compact: String = segment
            .to_ascii_lowercase()
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .collect();
        compact.ends_with("cash")
            || compact.ends_with("checking")
            || compact.ends_with("chequing")
            || compact.ends_with("savings")
            || compact.ends_with("wallet")
    })
}

fn infer_asset_classification(path: &str) -> AccountClassification {
    let is_explicitly_non_cash = path_has_keyword_token(
        path,
        &[
            "receivable",
            "accountsreceivable",
            "ar",
            "investments",
            "investment",
            "brokerage",
            "stocks",
            "stock",
            "crypto",
            "fixed",
            "fixedassets",
            "property",
            "equipment",
            "realestate",
            "vehicle",
            "vehicles",
            "inventory",
            "prepaid",
            "loan",
            "loans",
        ],
    );
    let is_cash_equivalent = !is_explicitly_non_cash
        && (path_has_keyword_token(
            path,
            &[
                "cash",
                "pettycash",
                "bank",
                "banking",
                "checking",
                "chequing",
                "savings",
                "saving",
                "wallet",
                "ewallet",
                "moneymarket",
                "treasury",
                "liquid",
                "clearing",
                "float",
            ],
        ) || path_has_cash_suffix(path));
    let cash_flow_activity = if is_cash_equivalent
        || path_has_keyword_token(
            path,
            &[
                "receivable",
                "accountsreceivable",
                "ar",
                "inventory",
                "prepaid",
            ],
        ) {
        CashFlowActivity::Operating
    } else {
        CashFlowActivity::Investing
    };
    AccountClassification {
        cash_flow_activity,
        is_cash_equivalent,
    }
}

crate::db_string_enum!(AccountType, "account type" {
    Asset => "Asset",
    Liability => "Liability",
    Equity => "Equity",
    Income => "Income",
    Expense => "Expense",
    Trading => "Trading",
});

/// Inferred cash flow activity and cash-equivalent classification for an account.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccountClassification {
    /// Cash flow statement section attributed to this account's postings.
    pub cash_flow_activity: CashFlowActivity,
    /// Whether the account counts as cash for liquidity and cash flow reports.
    pub is_cash_equivalent: bool,
}

/// Cash flow statement section attributed to an account's postings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum CashFlowActivity {
    /// Day-to-day operating receipts and payments.
    Operating,
    /// Acquisition or disposal of long-term assets and investments.
    Investing,
    /// Debt, equity, and owner capital movements.
    Financing,
}

crate::db_string_enum!(
    CashFlowActivity,
    "cash flow activity" {
        Operating => "Operating",
        Investing => "Investing",
        Financing => "Financing"
    }
);

#[derive(Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
struct RawAccountPath {
    raw: String,
    #[serde(default)]
    account_type: Option<AccountType>,
}

/// Validated flat colon-delimited account path (`Root:Segment:...`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", try_from = "RawAccountPath")]
pub struct AccountPath {
    raw: String,
    account_type: AccountType,
}

impl TryFrom<RawAccountPath> for AccountPath {
    type Error = FinncaError;

    fn try_from(value: RawAccountPath) -> Result<Self, Self::Error> {
        let parsed = Self::parse(&value.raw)?;
        if let Some(expected_type) = value.account_type
            && expected_type != parsed.account_type
        {
            return Err(FinncaError::InvalidAccountPath {
                path: value.raw,
                reason: "accountType does not match root segment of account path".to_string(),
            });
        }
        Ok(parsed)
    }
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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum StarterTemplate {
    /// Universal 29-account double-entry chart suited for personal, freelance, investment, and business books.
    #[serde(alias = "MinimalStarter")]
    StandardUniversal,
    /// Blank ledger with zero user accounts.
    EmptyLedger,
}

/// Specification for an account created from a [`StarterTemplate`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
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
    pub cash_flow_activity: CashFlowActivity,
    pub is_cash_equivalent: bool,
}

const UNIVERSAL_STARTER_CATALOG: &[(&str, AccountType, &str, CashFlowActivity, bool)] = &[
    (
        "Assets:Cash",
        AccountType::Asset,
        "Cash on hand and petty cash",
        CashFlowActivity::Operating,
        true,
    ),
    (
        "Assets:Bank:Checking",
        AccountType::Asset,
        "Primary operational checking and daily bank account",
        CashFlowActivity::Operating,
        true,
    ),
    (
        "Assets:Bank:Savings",
        AccountType::Asset,
        "Savings, emergency fund, and cash reserves",
        CashFlowActivity::Operating,
        true,
    ),
    (
        "Assets:Wallet:Digital",
        AccountType::Asset,
        "E-wallets, payment processors, and online balances",
        CashFlowActivity::Operating,
        true,
    ),
    (
        "Assets:Receivable",
        AccountType::Asset,
        "Money owed to you, reimbursements, and client invoices (A/R)",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Assets:Investments",
        AccountType::Asset,
        "Stocks, funds, bonds, precious metals, and long-term assets",
        CashFlowActivity::Investing,
        false,
    ),
    (
        "Liabilities:Credit-Card",
        AccountType::Liability,
        "Credit card balances and revolving credit lines",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Liabilities:Payable",
        AccountType::Liability,
        "Unpaid bills, vendor invoices, and short-term obligations (A/P)",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Liabilities:Tax-Payable",
        AccountType::Liability,
        "Tax reserves, VAT/sales tax collected, and taxes owed",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Liabilities:Loans",
        AccountType::Liability,
        "Personal loans, mortgages, and business financing",
        CashFlowActivity::Financing,
        false,
    ),
    (
        "Equity:Opening-Balances",
        AccountType::Equity,
        "Opening balance equity offset",
        CashFlowActivity::Financing,
        false,
    ),
    (
        "Equity:Capital",
        AccountType::Equity,
        "Owner contributions and paid-in capital",
        CashFlowActivity::Financing,
        false,
    ),
    (
        "Equity:Drawings",
        AccountType::Equity,
        "Owner withdrawals and personal distributions",
        CashFlowActivity::Financing,
        false,
    ),
    (
        "Income:Salary",
        AccountType::Income,
        "Employment wages, salary, and bonuses",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Income:Business",
        AccountType::Income,
        "Freelance services, client retainers, and product sales",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Income:Investments",
        AccountType::Income,
        "Interest, dividends, and realized capital gains",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Income:Reimbursements",
        AccountType::Income,
        "Expense repayments, refunds, and rebates",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Income:Other",
        AccountType::Income,
        "Gifts, grants, and miscellaneous income",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Housing",
        AccountType::Expense,
        "Rent, workspace, mortgage interest, and property upkeep",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Utilities",
        AccountType::Expense,
        "Electricity, water, internet, phone, and telecom",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Food",
        AccountType::Expense,
        "Groceries, dining, and team or client meals",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Transport",
        AccountType::Expense,
        "Fuel, transit, ride-share, and travel",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Health",
        AccountType::Expense,
        "Medical care, pharmacy, and insurance",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Software",
        AccountType::Expense,
        "Subscriptions, SaaS tools, domains, and cloud services",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Operations",
        AccountType::Expense,
        "Supplies, equipment, COGS/materials, and contractors",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Marketing",
        AccountType::Expense,
        "Advertising, promotion, and growth spend",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Finance",
        AccountType::Expense,
        "Bank fees, interest charges, and transfer or FX fees",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:Tax",
        AccountType::Expense,
        "Income tax, business tax, and government levies",
        CashFlowActivity::Operating,
        false,
    ),
    (
        "Expenses:General",
        AccountType::Expense,
        "Lifestyle, education, and miscellaneous expenses",
        CashFlowActivity::Operating,
        false,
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
                .map(
                    |&(path, account_type, description, cash_flow_activity, is_cash_equivalent)| {
                        StarterAccountSpec {
                            path: path.to_string(),
                            account_type,
                            currency_code: account_type
                                .is_single_currency_required()
                                .then(|| currency.clone()),
                            description: description.to_string(),
                            cash_flow_activity,
                            is_cash_equivalent,
                        }
                    },
                )
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::error::FinncaError;

    use super::{
        AccountClassification, AccountPath, AccountType, CashFlowActivity, StarterAccountSpec,
        StarterTemplate, starter_accounts,
    };

    #[cfg(feature = "specta")]
    fn assert_specta_type<T: specta::Type>() {}

    #[test]
    fn account_path_rejects_malformed_and_invalid_roots() {
        #[cfg(feature = "specta")]
        {
            assert_specta_type::<AccountType>();
            assert_specta_type::<AccountPath>();
        }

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

        #[cfg(feature = "specta")]
        {
            assert_specta_type::<StarterTemplate>();
            assert_specta_type::<StarterAccountSpec>();
            assert_specta_type::<super::CashFlowActivity>();
        }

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
            if spec.is_cash_equivalent {
                assert_eq!(spec.account_type, AccountType::Asset);
            }
        }

        let spec_by_path = |target: &str| {
            universal
                .iter()
                .find(|spec| spec.path == target)
                .unwrap_or_else(|| panic!("missing starter account '{target}'"))
        };
        assert!(spec_by_path("Assets:Cash").is_cash_equivalent);
        assert!(spec_by_path("Assets:Bank:Checking").is_cash_equivalent);
        assert!(!spec_by_path("Assets:Receivable").is_cash_equivalent);
        assert_eq!(
            spec_by_path("Assets:Receivable").cash_flow_activity,
            super::CashFlowActivity::Operating
        );
        assert_eq!(
            spec_by_path("Assets:Investments").cash_flow_activity,
            super::CashFlowActivity::Investing
        );
        assert_eq!(
            spec_by_path("Liabilities:Loans").cash_flow_activity,
            super::CashFlowActivity::Financing
        );
        assert_eq!(
            spec_by_path("Equity:Capital").cash_flow_activity,
            super::CashFlowActivity::Financing
        );
        assert_eq!(
            spec_by_path("Income:Salary").cash_flow_activity,
            super::CashFlowActivity::Operating
        );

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

    #[test]
    fn account_type_infers_cash_flow_classification_and_roundtrips_db_strings() {
        let classify = |kind: AccountType, path: &str| kind.infer_classification(path);

        assert_eq!(
            classify(AccountType::Asset, "Assets:Bank:Checking"),
            AccountClassification {
                cash_flow_activity: CashFlowActivity::Operating,
                is_cash_equivalent: true,
            }
        );
        assert_eq!(
            classify(AccountType::Asset, "Assets:Receivable:Client"),
            AccountClassification {
                cash_flow_activity: CashFlowActivity::Operating,
                is_cash_equivalent: false,
            }
        );
        assert_eq!(
            classify(AccountType::Asset, "Assets:Investments:Brokerage"),
            AccountClassification {
                cash_flow_activity: CashFlowActivity::Investing,
                is_cash_equivalent: false,
            }
        );
        assert_eq!(
            classify(AccountType::Liability, "Liabilities:Credit-Card"),
            AccountClassification {
                cash_flow_activity: CashFlowActivity::Operating,
                is_cash_equivalent: false,
            }
        );
        assert_eq!(
            classify(AccountType::Liability, "Liabilities:Loans:Mortgage"),
            AccountClassification {
                cash_flow_activity: CashFlowActivity::Financing,
                is_cash_equivalent: false,
            }
        );
        assert_eq!(
            classify(AccountType::Equity, "Equity:Capital"),
            AccountClassification {
                cash_flow_activity: CashFlowActivity::Financing,
                is_cash_equivalent: false,
            }
        );
        for kind in [
            AccountType::Income,
            AccountType::Expense,
            AccountType::Trading,
        ] {
            assert_eq!(
                classify(kind, "Income:Salary"),
                AccountClassification {
                    cash_flow_activity: CashFlowActivity::Operating,
                    is_cash_equivalent: false,
                }
            );
        }

        assert!(AccountType::Asset.supports_cash_equivalent());
        for kind in [
            AccountType::Liability,
            AccountType::Equity,
            AccountType::Income,
            AccountType::Expense,
            AccountType::Trading,
        ] {
            assert!(!kind.supports_cash_equivalent());
        }

        for kind in [
            AccountType::Asset,
            AccountType::Liability,
            AccountType::Equity,
            AccountType::Income,
            AccountType::Expense,
            AccountType::Trading,
        ] {
            assert_eq!(AccountType::from_str_db(kind.as_str()), Ok(kind));
        }
        assert!(matches!(
            AccountType::from_str_db("Unknown"),
            Err(FinncaError::StorageError { .. })
        ));
        assert_eq!(
            CashFlowActivity::from_str_db("Financing"),
            Ok(CashFlowActivity::Financing)
        );
        assert!(matches!(
            CashFlowActivity::from_str_db("Unknown"),
            Err(FinncaError::StorageError { .. })
        ));
    }

    #[test]
    fn infer_classification_handles_hyphenated_ias7_paths_and_serde_validates_account_path() {
        assert!(
            !AccountType::Asset
                .infer_classification("Assets:Accounts-Receivable")
                .is_cash_equivalent
        );
        assert_eq!(
            AccountType::Asset
                .infer_classification("Assets:Accounts-Receivable")
                .cash_flow_activity,
            CashFlowActivity::Operating
        );
        assert!(
            !AccountType::Asset
                .infer_classification("Assets:Fixed-Assets")
                .is_cash_equivalent
        );
        assert!(
            !AccountType::Asset
                .infer_classification("Assets:Real-Estate")
                .is_cash_equivalent
        );
        assert!(
            !AccountType::Asset
                .infer_classification("Assets:Crypto:BTC")
                .is_cash_equivalent
        );
        assert!(
            !AccountType::Asset
                .infer_classification("Assets:Stocks:AAPL")
                .is_cash_equivalent
        );
        assert!(
            AccountType::Asset
                .infer_classification("Assets:Petty-Cash")
                .is_cash_equivalent
        );
        assert_eq!(
            AccountType::Liability
                .infer_classification("Liabilities:Student-Loan")
                .cash_flow_activity,
            CashFlowActivity::Financing
        );
        assert_eq!(
            AccountType::Liability
                .infer_classification("Liabilities:Car-Loan")
                .cash_flow_activity,
            CashFlowActivity::Financing
        );

        let invalid_raw = super::RawAccountPath {
            raw: "InvalidRoot:Test".to_string(),
            account_type: Some(AccountType::Asset),
        };
        assert!(AccountPath::try_from(invalid_raw).is_err());

        let mismatched_raw = super::RawAccountPath {
            raw: "Assets:Cash".to_string(),
            account_type: Some(AccountType::Expense),
        };
        assert!(AccountPath::try_from(mismatched_raw).is_err());

        let valid_raw = super::RawAccountPath {
            raw: "Assets:Cash".to_string(),
            account_type: Some(AccountType::Asset),
        };
        assert!(AccountPath::try_from(valid_raw).is_ok());
    }
}
