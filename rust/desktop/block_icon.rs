//! The default server icon: a little pixel-art block in an isometric view, like the
//! blocks a Minecraft world is made of. Each server gets a random block (grass, snow,
//! stone, diamond ore, sand, planks, log or bricks) seeded by its id, so it keeps the
//! same one. The textures are drawn here from simple patterns.

use gpui_kit::*;
use std::sync::{Arc, LazyLock};

/// Pixels per block face edge.
const GRID: usize = 8;

/// A stable pseudo-random value in 0..1 for one texture pixel.
fn noise(seed: u32, face: u32, x: usize, y: usize) -> f32 {
    let mut h = seed
        .wrapping_mul(0x9E37_79B1)
        .wrapping_add(face.wrapping_mul(0x85EB_CA6B))
        .wrapping_add((x as u32).wrapping_mul(0xC2B2_AE35))
        .wrapping_add((y as u32).wrapping_mul(0x27D4_EB2F));
    h ^= h >> 15;
    h = h.wrapping_mul(0x2C1B_3C6D);
    h ^= h >> 12;
    (h & 0xffff) as f32 / 65535.
}

fn pick(palette: &[u32], value: f32) -> Hsla {
    let index = ((value * palette.len() as f32) as usize).min(palette.len() - 1);
    rgb(palette[index]).into()
}

/// The blocks a server can get. Picked at random per server, then kept.
#[derive(Clone, Copy)]
enum Kind {
    Grass,
    Snow,
    Stone,
    DiamondOre,
    Sand,
    Planks,
    Log,
    Bricks,
}

const KINDS: [Kind; 8] = [
    Kind::Grass,
    Kind::Snow,
    Kind::Stone,
    Kind::DiamondOre,
    Kind::Sand,
    Kind::Planks,
    Kind::Log,
    Kind::Bricks,
];

const GRASS: [u32; 4] = [0x5d9c3a, 0x6aab42, 0x79b84c, 0x4f8a31];
const DIRT: [u32; 4] = [0x8a5a3b, 0x7a4e33, 0x96664a, 0x6b432c];
const SNOW: [u32; 3] = [0xf4f7fb, 0xe6ecf3, 0xffffff];
const STONE: [u32; 4] = [0x8c8c8c, 0x7d7d7d, 0x999999, 0x6e6e6e];
const DIAMOND: [u32; 3] = [0x5de0d6, 0x2fb8b0, 0x9af2ea];
const SAND: [u32; 4] = [0xdcd09a, 0xd2c48b, 0xe5daa8, 0xc8b97e];
const PLANKS: [u32; 3] = [0xb08a55, 0xa27c4a, 0xbb9662];
const BARK: [u32; 3] = [0x6b4f2e, 0x5a4126, 0x76583a];
const RINGS: [u32; 2] = [0xb8925a, 0x9c7746];
const BRICK: [u32; 3] = [0xa4503c, 0x96473a, 0xb05a44];

/// The color of one texture pixel. `face` is 0 for the top, 1 and 2 for the sides;
/// `y` counts down from the top edge of a side.
fn texel(kind: Kind, seed: u32, face: u32, x: usize, y: usize) -> Hsla {
    let n = noise(seed, face, x, y);
    let side = face != 0;
    // How far a top layer (grass, snow) hangs down a side, unevenly per column.
    let reach = 2 + usize::from(noise(seed, face + 7, x, 0) > 0.55);
    match kind {
        Kind::Grass if !side || y < reach => pick(&GRASS, n),
        Kind::Snow if !side || y < reach => pick(&SNOW, n),
        Kind::Grass | Kind::Snow => pick(&DIRT, n),
        Kind::Stone => pick(&STONE, n),
        Kind::DiamondOre => {
            // A few gem clusters scattered through stone.
            let cluster = noise(seed, face + 3, x / 2, y / 2) > 0.72 && n > 0.25;
            if cluster {
                pick(&DIAMOND, n)
            } else {
                pick(&STONE, n)
            }
        }
        Kind::Sand => pick(&SAND, n),
        Kind::Planks => {
            let seam = if side { y % 4 == 3 } else { x % 4 == 3 };
            if seam {
                rgb(0x7a5a33).into()
            } else {
                pick(&PLANKS, n)
            }
        }
        Kind::Log if side => {
            // Bark runs in vertical streaks.
            pick(&BARK, (n + noise(seed, face, x, 0)) / 2.)
        }
        Kind::Log => {
            // Growth rings on the cut top.
            let dx = x as f32 - 3.5;
            let dy = y as f32 - 3.5;
            let ring = (dx * dx + dy * dy).sqrt();
            if ring > 3.4 {
                pick(&BARK, n)
            } else {
                rgb(RINGS[(ring as usize) % 2]).into()
            }
        }
        Kind::Bricks => {
            // Rows of bricks with offset joints and light mortar between them.
            let row = y / 2;
            let joint = (x + if row.is_multiple_of(2) { 0 } else { 2 }) % 4 == 3;
            if y % 2 == 1 || joint {
                rgb(0xb8ada0).into()
            } else {
                pick(&BRICK, n)
            }
        }
    }
}

/// Darkens a side so the block reads as lit from above.
fn shade(color: Hsla, amount: f32) -> Hsla {
    hsla(color.h, color.s, color.l * amount, 1.)
}

/// `key` is anything stable about the server, such as its id: it decides which block
/// the server gets and the grain of the texture.
pub fn block(key: &str, size: f32) -> impl IntoElement {
    let seed = key.bytes().fold(2166136261u32, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(16777619)
    });
    Block { seed, size }
}

#[derive(IntoElement)]
struct Block {
    seed: u32,
    size: f32,
}

impl RenderOnce for Block {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        // A seed identifies both the material and its grain. Let the element
        // own its texture so it is released when the server leaves the view.
        let key = ("block-texture", self.seed as usize).into();
        let sprite = window.with_global_id(key, |key, window| {
            window.with_element_state(key, |old: Option<Arc<RenderImage>>, _| {
                let image = old.unwrap_or_else(|| Arc::new(texture(self.seed)));
                (image.clone(), image)
            })
        });
        img(sprite).size(px(self.size)).flex_shrink_0()
    }
}

// One sprite per block instead of rebuilding 192 paths on every paint.
// Two device pixels per logical pixel at the largest icon size, with a
// little headroom. The projection is identical for every material.
const EDGE: usize = 96;
const FACE: usize = GRID * GRID;
const CLEAR: usize = 3 * FACE;

fn cell(x: usize, y: usize) -> usize {
    let edge = EDGE as f32;
    let width = edge * 0.84;
    let top = (edge - width * (0.50 + 0.56)) / 2.;
    // Invert the diamond and side transforms in units of one block width.
    let x = (x as f32 + 0.5 - edge / 2.) / width;
    let y = (y as f32 + 0.5 - top) / width;
    let seam = 0.5 - 0.5 * x.abs();
    let (face, u, v) = if y < seam {
        (0, 2. * y + x, 2. * y - x)
    } else if x < 0. {
        (1, 1. + 2. * x, (y - seam) / 0.56)
    } else {
        (2, 2. * x, (y - seam) / 0.56)
    };
    if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
        return CLEAR;
    }
    face * FACE + (v * GRID as f32) as usize * GRID + (u * GRID as f32) as usize
}

fn texture(seed: u32) -> RenderImage {
    static CELLS: LazyLock<Vec<u8>> = LazyLock::new(|| {
        (0..EDGE * EDGE)
            .map(|i| cell(i % EDGE, i / EDGE) as u8)
            .collect()
    });
    let kind = KINDS[(seed >> 7) as usize % KINDS.len()];
    let mut palette = [[0u8; 4]; CLEAR + 1];
    for (i, pixel) in palette[..CLEAR].iter_mut().enumerate() {
        let face = i / FACE;
        let color = texel(kind, seed, face as u32, i % GRID, i % FACE / GRID);
        let lit = shade(color, [1., 0.78, 0.6][face]);
        let [r, g, b, a] = u32::from(Rgba::from(lit)).to_be_bytes();
        *pixel = [b, g, r, a]; // GPUI takes BGRA.
    }
    let mut image = image::RgbaImage::new(EDGE as u32, EDGE as u32);
    for (pixel, &cell) in image.pixels_mut().zip(CELLS.iter()) {
        pixel.0 = palette[cell as usize];
    }
    RenderImage::new([image::Frame::new(image)])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[::core::prelude::v1::test]
    fn projection_keeps_all_three_faces_and_has_no_internal_gaps() {
        let mut seen = [false; CLEAR + 1];
        for y in 0..EDGE {
            let row = (0..EDGE).map(|x| cell(x, y)).collect::<Vec<_>>();
            for &index in &row {
                seen[index] = true;
            }
            if let Some(first) = row.iter().position(|&i| i != CLEAR) {
                let last = EDGE - first;
                assert!(!row[first..last].contains(&CLEAR));
            }
        }
        assert!(seen.into_iter().all(|v| v));
        assert_eq!(cell(48, 20) / FACE, 0);
        assert_eq!(cell(20, 54) / FACE, 1);
        assert_eq!(cell(76, 54) / FACE, 2);
    }

    #[::core::prelude::v1::test]
    fn block_textures_are_deterministic_with_transparent_corners() {
        let first = texture(17);
        let bytes = first.as_bytes(0).unwrap();
        assert_eq!(bytes.len(), EDGE * EDGE * 4);
        assert_eq!(bytes[3], 0);
        assert_eq!(bytes[4 * (EDGE * 48 + 48) + 3], 255);
        assert_eq!(texture(17).as_bytes(0).unwrap(), bytes);
        assert_ne!(texture(18).as_bytes(0).unwrap(), bytes);
    }
}
