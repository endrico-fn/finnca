#[macro_export]
macro_rules! db_string_enum {
    ($name:ident, $label:literal { $($variant:ident => $text:literal),+ $(,)? }) => {
        impl $name {
            /// Returns the canonical database string representation.
            #[must_use]
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }

            /// Parses the value from its stored database string.
            ///
            /// # Errors
            ///
            /// Returns a storage error when `raw` is not a recognized value.
            pub fn from_str_db(raw: &str) -> Result<Self, $crate::FinncaError> {
                match raw {
                    $($text => Ok(Self::$variant),)+
                    _ => Err($crate::FinncaError::StorageError {
                        message: format!(concat!("invalid ", $label, " '{}'"), raw),
                    }),
                }
            }
        }
    };
}
