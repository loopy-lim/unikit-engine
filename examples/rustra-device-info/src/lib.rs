use unikit_bridge::prelude::*;

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct MemoryRequest {
    process: bool,
}

#[derive(Serialize, Deserialize, JsonSchema)]
pub struct MemoryReading {
    bytes: f64,
}

#[command]
pub fn linux_memory(input: MemoryRequest) -> Result<MemoryReading> {
    let (path, key) = if input.process {
        ("/proc/self/status", "VmRSS:")
    } else {
        ("/proc/meminfo", "MemTotal:")
    };
    let stats = std::fs::read_to_string(path)
        .map_err(|_| UnikitError::internal("Cannot read Linux memory statistics"))?;
    let bytes = stats
        .lines()
        .find_map(|line| line.strip_prefix(key))
        .and_then(|value| value.trim().strip_suffix(" kB"))
        .and_then(|value| value.parse::<u64>().ok())
        .and_then(|kb| kb.checked_mul(1024))
        .ok_or_else(|| UnikitError::internal("Missing Linux memory measurement"))?;
    Ok(MemoryReading {
        bytes: bytes as f64,
    })
}

pub fn register_commands(builder: PackageBuilder) -> PackageBuilder {
    register!(builder, linux_memory)
}
