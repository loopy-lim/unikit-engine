use base64::{Engine, engine::general_purpose::STANDARD};
use std::io::Read;
use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct RandomRequest {
    size: u32,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct RandomResponse {
    data: String,
}

#[command]
pub fn linux_random(input: RandomRequest) -> Result<RandomResponse> {
    if input.size > 65_536 {
        return Err(UnikitError::invalid_args("Expected at most 65536 bytes"));
    }
    let mut bytes = vec![0; input.size as usize];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|_| UnikitError::internal("Linux random source unavailable"))?;
    Ok(RandomResponse {
        data: STANDARD.encode(bytes),
    })
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_random)
}
