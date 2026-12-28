use super::color;
use skia_safe::{ImageFilter, color_filters, image_filters};

const IDENTITY: [f32; 20] = [
    1., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 0., 1., 0.,
];

fn matrix(kind: u32, value: f32) -> Option<[f32; 20]> {
    let mut m = IDENTITY;
    let t = value.min(1.);
    match kind {
        1 | 2 | 5 => {
            let (factor, offset) = match kind {
                1 => (value, 0.),
                2 => (value, (1. - value) / 2.),
                _ => (1. - 2. * t, t),
            };
            for i in 0..3 {
                m[i * 6] = factor;
                m[i * 5 + 4] = offset;
            }
        }
        3 | 7 | 8 => {
            let (weights, amount) = match kind {
                3 => ([[0.2126, 0.7152, 0.0722]; 3], t),
                7 => ([[0.213, 0.715, 0.072]; 3], 1. - value),
                _ => (
                    [
                        [0.393, 0.769, 0.189],
                        [0.349, 0.686, 0.168],
                        [0.272, 0.534, 0.131],
                    ],
                    t,
                ),
            };
            for (row, weights) in m.chunks_exact_mut(5).zip(weights) {
                for (v, w) in row.iter_mut().zip(weights) {
                    *v += (w - *v) * amount;
                }
            }
        }
        4 => {
            let (s, c) = value.to_radians().sin_cos();
            let base = [0.213, 0.715, 0.072];
            let skew = [
                [-0.213, -0.715, 0.928],
                [0.143, 0.140, -0.283],
                [-0.787, 0.715, 0.072],
            ];
            for (row, skew) in m.chunks_exact_mut(5).zip(skew) {
                for ((v, w), k) in row.iter_mut().zip(base).zip(skew) {
                    *v = w + c * (*v - w) + s * k;
                }
            }
        }
        6 => m[18] = t,
        _ => return None,
    }
    Some(m)
}

#[derive(Clone)]
pub(super) struct Filter {
    pub image: ImageFilter,
    pub shadow: bool,
}

pub(super) fn decode(bytes: &[u8], offset: u32, count: u32) -> Option<Filter> {
    if !(1..=32).contains(&count) {
        return None;
    }
    let start = offset as usize;
    let mut input = None;
    let mut shadow = false;
    for data in bytes
        .get(start..start.checked_add(20 * count as usize)?)?
        .chunks_exact(20)
    {
        let mut words = data
            .chunks_exact(4)
            .map(|chunk| u32::from_ne_bytes(chunk.try_into().unwrap()));
        let kind = words.next()?;
        let value = f32::from_bits(words.next()?);
        let x = f32::from_bits(words.next()?);
        let y = f32::from_bits(words.next()?);
        let rgba = words.next()?;
        if ![value, x, y]
            .iter()
            .all(|v| v.is_finite() && v.abs() <= 1_000_000.)
            || (value < 0. && kind != 4)
            || (matches!(kind, 0 | 9) && value > 256.)
            || (kind != 9 && (x != 0. || y != 0. || rgba != 0))
        {
            return None;
        }
        input = Some(match kind {
            0 if value == 0. => continue,
            0 => image_filters::blur((value, value), None, input, None)?,
            9 => {
                shadow = true;
                image_filters::drop_shadow((x, y), (value, value), color(rgba), None, input, None)?
            }
            _ => image_filters::color_filter(
                color_filters::matrix_row_major(&matrix(kind, value)?, None),
                input,
                None,
            )?,
        });
    }
    let image = input.or_else(|| {
        image_filters::color_filter(color_filters::matrix_row_major(&IDENTITY, None), None, None)
    })?;
    Some(Filter { image, shadow })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_bounded_filter_chain() {
        let encode =
            |kind: u32, v: f32| [kind, v.to_bits(), 0, 0, 0].map(u32::to_ne_bytes).concat();
        for kind in 0..=9 {
            assert!(decode(&encode(kind, 1.), 0, 1).is_some());
        }
        assert!(decode(&encode(10, 1.), 0, 1).is_none());
        assert!(decode(&encode(3, f32::NAN), 0, 1).is_none());
        assert!(decode(&encode(0, 512.), 0, 1).is_none());
        assert!(decode(&encode(1, 1.), 0, 2).is_none());
        assert!(decode(&encode(2, 1.).repeat(33), 0, 33).is_none());
        assert_eq!(matrix(4, 0.).unwrap(), IDENTITY);
        let hue = matrix(4, 90.).unwrap();
        assert!(hue[0].abs() < 0.0001 && (hue[5] - 0.356).abs() < 0.0001 && hue[10] < 0.);
        for sigma in [0., 0.00001, 256.] {
            assert!(decode(&encode(0, sigma), 0, 1).is_some(), "{sigma}");
        }
        assert!(decode(&encode(9, 0.), 0, 1).unwrap().shadow);
    }
}
