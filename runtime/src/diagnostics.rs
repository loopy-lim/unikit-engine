use std::{fmt::Arguments, io::Write};

pub(crate) fn line(message: Arguments<'_>) {
    let _ = std::io::stderr().write_all(format!("{message}\n").as_bytes());
}
