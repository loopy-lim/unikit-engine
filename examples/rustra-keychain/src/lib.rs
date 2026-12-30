use dbus_secret_service::{EncryptionType, SecretService};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct KeychainRequest {
    operation: String,
    service: String,
    username: String,
    password: String,
}

#[derive(Default, Serialize, Deserialize, JsonSchema)]
pub struct KeychainResponse {
    found: bool,
    username: String,
    password: String,
}

fn unavailable(_: dbus_secret_service::Error) -> UnikitError {
    UnikitError::internal("Secret Service unavailable or locked")
}

#[command]
pub fn linux_keychain(input: KeychainRequest) -> Result<KeychainResponse> {
    let dir = std::env::var_os("UNIKIT_ENGINE_APP_DATA")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute() && dir.parent().is_some())
        .ok_or_else(|| UnikitError::internal("Missing application storage"))?;
    let operation = input.operation.as_str();
    if input.service.is_empty() || !matches!(operation, "get" | "set" | "has" | "reset") {
        return Err(UnikitError::invalid_args("Invalid Keychain request"));
    }
    let app = format!("{:x}", Sha256::digest(dir.as_os_str().as_encoded_bytes()));
    let service = format!("{:x}", Sha256::digest(input.service.as_bytes()));
    let attributes = HashMap::from([
        ("xdg:schema", "dev.unikit.GenericPassword.v1"),
        ("unikit-app", app.as_str()),
        ("unikit-service", service.as_str()),
    ]);
    let bus = SecretService::connect_with_max_prompt_timeout(EncryptionType::Dh, 10)
        .map_err(unavailable)?;
    let collection = bus.get_default_collection().map_err(unavailable)?;
    if collection.is_locked().map_err(unavailable)? {
        return Err(UnikitError::internal("Keychain collection locked"));
    }
    let mut result = KeychainResponse::default();
    if operation == "set" {
        if input.username.is_empty() || input.password.is_empty() {
            return Err(UnikitError::invalid_args("Invalid Keychain credentials"));
        }
        let secret = serde_json::to_vec(&(input.username, input.password))
            .map_err(|_| UnikitError::internal("Cannot encode Keychain credentials"))?;
        collection
            .create_item(
                "UniKit generic password",
                attributes,
                &secret,
                true,
                "application/json",
            )
            .map_err(unavailable)?;
        result.found = true;
    } else {
        let items = collection.search_items(attributes).map_err(unavailable)?;
        result.found = !items.is_empty();
        for item in items {
            if item.is_locked().map_err(unavailable)? {
                return Err(UnikitError::internal("Keychain item locked"));
            }
            if operation == "reset" {
                item.delete().map_err(unavailable)?;
            } else if operation == "get" {
                let secret = item.get_secret().map_err(unavailable)?;
                let (username, password): (String, String) = serde_json::from_slice(&secret)
                    .map_err(|_| UnikitError::internal("Invalid Keychain item"))?;
                result.username = username;
                result.password = password;
                break;
            }
        }
    }
    Ok(result)
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_keychain)
}
