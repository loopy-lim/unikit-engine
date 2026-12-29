use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Motion {
    nodes: HashMap<u64, Value>,
    parents: HashMap<u64, u64>,
    views: BTreeMap<u64, u64>,
    drivers: BTreeMap<u64, Driver>,
    listeners: HashSet<u64>,
    last: BTreeMap<u64, String>,
    dirty: bool,
    pub deadline: Option<Instant>,
}

struct Driver {
    tag: u64,
    start: Instant,
    from: f64,
    config: Value,
    remaining: i64,
}

impl Driver {
    fn sample(&self, now: Instant) -> (f64, bool) {
        let t = now.saturating_duration_since(self.start).as_secs_f64();
        let c = &self.config;
        let to = c["toValue"].as_f64().unwrap_or(self.from);
        if self.remaining == 0 {
            return (self.from, true);
        }
        if let Some(frames) = c["frames"].as_array() {
            let index = (t * 60.).round() as usize;
            let progress = frames.get(index).and_then(Value::as_f64).unwrap_or(1.);
            return (
                self.from + (to - self.from) * progress,
                index + 1 >= frames.len(),
            );
        }
        if c["type"] == "decay" {
            let velocity = c["velocity"].as_f64().unwrap_or(0.);
            let friction = (1. - c["deceleration"].as_f64().unwrap_or(0.998)).max(1e-6);
            let factor = (-friction * 1000. * t).exp();
            return (
                self.from + velocity * (1. - factor) / friction,
                (velocity * factor).abs() < 0.001,
            );
        }
        let mass = c["mass"].as_f64().unwrap_or(1.).max(1e-6);
        let omega = (c["stiffness"].as_f64().unwrap_or(100.).max(0.) / mass).sqrt();
        let damping = c["damping"].as_f64().unwrap_or(10.).max(0.) / (2. * mass);
        let speed = c["initialVelocity"].as_f64().unwrap_or(0.);
        let dx = self.from - to;
        let (position, velocity) = if damping < omega {
            let f = (omega * omega - damping * damping).sqrt();
            let (sin, cos) = (f * t).sin_cos();
            let envelope = (-damping * t).exp();
            let b = (speed + damping * dx) / f;
            let x = envelope * (dx * cos + b * sin);
            (x, envelope * f * (b * cos - dx * sin) - damping * x)
        } else {
            let envelope = (-omega * t).exp();
            let b = speed + omega * dx;
            let x = envelope * (dx + b * t);
            (x, envelope * b - omega * x)
        };
        let stopped = (c["overshootClamping"] == true && dx * position < 0.)
            || (position.abs() <= c["restDisplacementThreshold"].as_f64().unwrap_or(0.001)
                && velocity.abs() <= c["restSpeedThreshold"].as_f64().unwrap_or(0.001));
        (if stopped { to } else { to + position }, stopped)
    }
}

fn easing(config: &Value, t: f64) -> Option<f64> {
    let Some(stops) = config["easingStops"].as_array() else {
        return Some(t);
    };
    if !(0.0..=1.0).contains(&t) || stops.len() < 2 {
        return Some(t);
    }
    let i = stops
        .partition_point(|p| p[0].as_f64().is_some_and(|x| x < t))
        .clamp(1, stops.len() - 1);
    let (a, b) = (&stops[i - 1], &stops[i]);
    let (left, right) = (a[0].as_f64()?, b[0].as_f64()?);
    let (lo, hi) = (a[1].as_f64()?, b[1].as_f64()?);
    (right > left).then(|| lo + (hi - lo) * (t - left) / (right - left))
}

fn packed(r: f64, g: f64, b: f64, a: f64) -> f64 {
    let byte = |v: f64| v.round().clamp(0., 255.) as u32;
    ((byte(a) << 24) | (byte(r) << 16) | (byte(g) << 8) | byte(b)) as f64
}

fn interpolate(config: &Value, x: f64) -> Option<f64> {
    let input = config["inputRange"].as_array()?;
    let output = config["outputRange"].as_array()?;
    if input.len() < 2 || input.len() != output.len() {
        return None;
    }
    let mut i = 0;
    while i + 2 < input.len() && x > input[i + 1].as_f64()? {
        i += 1;
    }
    let (a, b) = (input[i].as_f64()?, input[i + 1].as_f64()?);
    let (lo, hi) = (output[i].as_f64()?, output[i + 1].as_f64()?);
    if x < a || x > b {
        let side = if x < a {
            "extrapolateLeft"
        } else {
            "extrapolateRight"
        };
        match config[side].as_str() {
            Some("identity") => return Some(x),
            Some("clamp") => return Some(if x < a { lo } else { hi }),
            _ => (),
        }
    }
    if a == b {
        return Some(if x <= a { lo } else { hi });
    }
    let t = easing(config, (x - a) / (b - a))?;
    if config["outputType"] == "color" {
        let channel = |shift: u32| {
            let get = |color: f64| ((color as i64 as u32 >> shift) & 255) as f64;
            get(lo) + (get(hi) - get(lo)) * t
        };
        return Some(packed(channel(16), channel(8), channel(0), channel(24)));
    }
    Some(lo + (hi - lo) * t)
}

impl Motion {
    fn value(&self, tag: u64, budget: &mut usize) -> Option<f64> {
        *budget = budget.checked_sub(1)?;
        let n = self.nodes.get(&tag)?;
        let value = match n["type"].as_str()? {
            "value" => n["value"].as_f64()? + n["offset"].as_f64().unwrap_or(0.),
            "interpolation" => interpolate(n, self.value(*self.parents.get(&tag)?, budget)?)?,
            "color" => packed(
                self.value(n["r"].as_u64()?, budget)?,
                self.value(n["g"].as_u64()?, budget)?,
                self.value(n["b"].as_u64()?, budget)?,
                self.value(n["a"].as_u64()?, budget)? * 255.,
            ),
            op @ ("addition" | "subtraction" | "multiplication" | "division") => {
                let mut inputs = n["input"].as_array()?.iter();
                let first = self.value(inputs.next()?.as_u64()?, budget)?;
                inputs.try_fold(first, |a, entry| {
                    let b = self.value(entry.as_u64()?, budget)?;
                    Some(match op {
                        "addition" => a + b,
                        "subtraction" => a - b,
                        "multiplication" => a * b,
                        _ => a / b,
                    })
                })?
            }
            "modulus" => self
                .value(n["input"].as_u64()?, budget)?
                .rem_euclid(n["modulus"].as_f64()?),
            _ => return None,
        };
        value.is_finite().then_some(value)
    }

    fn style(&self, props: u64) -> Option<String> {
        let props = self.nodes.get(&props)?;
        let style = &self.nodes.get(&props["props"]["style"].as_u64()?)?["style"];
        let mut css = String::new();
        for (key, property) in [
            ("backgroundColor", "background-color"),
            ("color", "color"),
            ("borderColor", "border-color"),
        ] {
            if let Some(argb) = style[key].as_u64().and_then(|id| self.value(id, &mut 128)) {
                let c = argb as i64 as u32;
                css.push_str(&format!(
                    "{property}:rgba({},{},{},{});",
                    c >> 16 & 255,
                    c >> 8 & 255,
                    c & 255,
                    (c >> 24) as f64 / 255.
                ));
            }
        }
        if let Some(v) = style["opacity"]
            .as_u64()
            .and_then(|id| self.value(id, &mut 128))
        {
            css.push_str(&format!("opacity:{};", v.clamp(0., 1.)));
        }
        if let Some(transform) = style["transform"]
            .as_u64()
            .and_then(|id| self.nodes.get(&id))
        {
            let mut steps = Vec::new();
            for t in transform["transforms"]
                .as_array()
                .or_else(|| transform["value"].as_array())?
            {
                let (key, arg) = if let Some(key) = t["property"].as_str() {
                    (key, t)
                } else {
                    let (key, val) = t.as_object()?.iter().next()?;
                    (key.as_str(), val)
                };
                let unit = match key {
                    "translateX" | "translateY" | "perspective" => "px",
                    "scale" | "scaleX" | "scaleY" => "",
                    "rotate" | "rotateX" | "rotateY" | "rotateZ" | "skewX" | "skewY" => "rad",
                    _ => continue,
                };
                let value = if let Some(id) = arg["nodeTag"].as_u64() {
                    self.value(id, &mut 128)?
                } else {
                    arg.as_f64().or_else(|| arg["value"].as_f64())?
                };
                steps.push(format!("{key}({value}{unit})"));
            }
            if !steps.is_empty() {
                css.push_str(&format!("transform:{};", steps.join(" ")));
            }
        }
        Some(css)
    }

    fn end(&mut self, id: u64, finished: bool, events: &mut Vec<Value>) {
        if let Some(driver) = self.drivers.remove(&id) {
            events.push(
                json!({"id":id,"finished":finished,"value": self.value(driver.tag, &mut 128)}),
            );
        }
    }

    pub fn apply(&mut self, ops: &[Value], now: Instant) -> Vec<Value> {
        let mut events = Vec::new();
        for op in ops {
            let Some(id) = op[1].as_u64() else { continue };
            let other = op[2].as_u64().unwrap_or_default();
            match op[0].as_str().unwrap_or_default() {
                "createAnimatedNode" | "updateAnimatedNodeConfig" => {
                    if op[2].is_object() {
                        self.nodes.insert(id, op[2].clone());
                    }
                }
                "connectAnimatedNodes" => {
                    self.parents.insert(other, id);
                }
                "disconnectAnimatedNodes" => {
                    if self.parents.get(&other) == Some(&id) {
                        self.parents.remove(&other);
                    }
                }
                "connectAnimatedNodeToView" => {
                    self.views.insert(id, other);
                }
                "disconnectAnimatedNodeFromView" | "restoreDefaultValues" => {
                    self.views.remove(&id);
                }
                "startListeningToAnimatedNodeValue" => {
                    self.listeners.insert(id);
                }
                "stopListeningToAnimatedNodeValue" => {
                    self.listeners.remove(&id);
                }
                "getValue" => events.push(json!({"query":other,"value":self.value(id, &mut 128)})),
                "startAnimatingNode" => {
                    let config = &op[3];
                    let from = self.nodes.get(&other).and_then(|n| n["value"].as_f64());
                    if let Some(from) = from
                        && matches!(config["type"].as_str(), Some("frames" | "spring" | "decay"))
                    {
                        self.drivers.insert(
                            id,
                            Driver {
                                tag: other,
                                start: now,
                                from,
                                config: config.clone(),
                                remaining: config["iterations"].as_i64().unwrap_or(1),
                            },
                        );
                    } else {
                        events.push(json!({"id":id,"finished":false}));
                    }
                }
                "stopAnimation" => self.end(id, false, &mut events),
                "dropAnimatedNode" | "setAnimatedNodeValue" => {
                    let running: Vec<_> = self
                        .drivers
                        .iter()
                        .filter(|(_, d)| d.tag == id)
                        .map(|(&id, _)| id)
                        .collect();
                    for driver in running {
                        self.end(driver, false, &mut events);
                    }
                    if op[0] == "dropAnimatedNode" {
                        self.nodes.remove(&id);
                        self.parents.remove(&id);
                        self.views.remove(&id);
                        self.listeners.remove(&id);
                    } else if let Some(n) = self.nodes.get_mut(&id) {
                        n["value"] = op[2].clone();
                    }
                }
                op_name @ ("setAnimatedNodeOffset"
                | "flattenAnimatedNodeOffset"
                | "extractAnimatedNodeOffset") => {
                    if let Some(n) = self.nodes.get_mut(&id) {
                        let sum =
                            n["value"].as_f64().unwrap_or(0.) + n["offset"].as_f64().unwrap_or(0.);
                        match op_name {
                            "setAnimatedNodeOffset" => n["offset"] = op[2].clone(),
                            "flattenAnimatedNodeOffset" => {
                                n["value"] = json!(sum);
                                n["offset"] = json!(0);
                            }
                            _ => {
                                n["offset"] = json!(sum);
                                n["value"] = json!(0);
                            }
                        }
                    }
                }
                _ => (),
            }
        }
        self.dirty = true;
        self.deadline = Some(now);
        events
    }

    pub fn tick(&mut self, now: Instant) -> (Vec<Value>, Vec<Value>) {
        let mut events = Vec::new();
        let mut done = Vec::new();
        for (&id, driver) in &mut self.drivers {
            let (value, finished) = driver.sample(now);
            if let Some(node) = self.nodes.get_mut(&driver.tag) {
                node["value"] = json!(value);
            }
            if finished {
                if driver.remaining == 1 || driver.remaining == 0 {
                    done.push(id);
                } else {
                    if driver.remaining > 1 {
                        driver.remaining -= 1;
                    }
                    driver.start = now;
                }
            }
        }
        for id in done {
            self.end(id, true, &mut events);
        }
        for &tag in &self.listeners {
            if let Some(value) = self.value(tag, &mut 128) {
                events.push(json!({"tag":tag,"value":value}));
            }
        }
        let mut styles = BTreeMap::new();
        for (&id, &view) in &self.views {
            if let Some(style) = self.style(id) {
                styles.insert(view, style);
            }
        }
        let mut changes = Vec::new();
        for (&view, style) in &styles {
            if self.last.get(&view) != Some(style) {
                changes.push(json!([view, style]));
            }
        }
        if self.dirty {
            for &view in self.last.keys() {
                if !styles.contains_key(&view) {
                    changes.push(json!([view, ""]));
                }
            }
        }
        self.last = styles;
        self.dirty = false;
        self.deadline = (!self.drivers.is_empty()).then(|| now + Duration::from_secs_f64(1. / 60.));
        (changes, events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolation_uses_easing_stops_and_separate_argb_channels() {
        let config = json!({"inputRange":[0,1],"outputRange":[-65536,4278190335_u32],"outputType":"color",
            "easingStops":[[0,0],[0.5,0.25],[1,1]],"extrapolateLeft":"clamp"});
        assert_eq!(interpolate(&config, 0.5), Some(0xffbf0040_u32 as f64));
        assert_eq!(interpolate(&config, -1.), Some(-65536.));
    }

    #[test]
    fn cancellation_notifies_once_and_disconnection_restores_the_view() {
        let mut motion = Motion::default();
        let start = Instant::now();
        let ops = json!([
            ["createAnimatedNode",1,{"type":"value","value":0}],
            ["createAnimatedNode",2,{"type":"style","style":{"opacity":1}}],
            ["createAnimatedNode",3,{"type":"props","props":{"style":2}}],
            ["connectAnimatedNodeToView",3,42],
            ["startAnimatingNode",9,1,{"type":"frames","frames":[0,0.5,1],"toValue":1}]
        ]);
        motion.apply(ops.as_array().unwrap(), start);
        let (styles, _) = motion.tick(start + Duration::from_millis(17));
        assert_eq!(styles, vec![json!([42, "opacity:0.5;"])]);
        let stopped = motion.apply(
            &[
                json!(["stopAnimation", 9]),
                json!(["stopAnimation", 9]),
                json!(["disconnectAnimatedNodeFromView", 3, 42]),
            ],
            start,
        );
        assert_eq!(stopped, vec![json!({"id":9,"finished":false,"value":0.5})]);
        assert_eq!(motion.tick(start).0, vec![json!([42, ""])]);
        assert!(motion.deadline.is_none());
    }
}
