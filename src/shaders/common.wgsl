// Shared by prepare.wgsl and sim.wgsl (prepended in engine.ts).

// Everything that defines a flake's growth; written once per flake.
struct Recipe {
  n: u32,
  seed: u32,
  limitR: u32,        // growth stops at this hex radius
  maxR: u32,          // largest usable reservoir radius
  stageCount: u32,
  maxSteps: u32,
  stall: u32,         // freeze after this many steps without radius growth
  grace: u32,         // steps simulated after reaching limitR (lets tips fill in)
  rho: f32,
  sigma: f32,
  blend: f32,         // radius fraction over which consecutive stages blend
  _pad: f32,
  rings: vec4f,       // radii (cells) at which a growth ring is recorded
  stageA: array<vec4f, 3>,  // beta, alpha, theta, kappa
  stageB: array<vec4f, 3>,  // mu, gamma, until (radius fraction), -
  steerCount: u32,          // > 0: a steered flake, parameters from steer[] instead of stages
  steerCommitted: u32,      // buckets the player has set; growth holds at the next one
  steerFinal: u32,          // 1: no more buckets are coming, so stop there instead of holding
  _p5: u32,
  steer: array<vec4f, 96>,  // per bucket: (beta, alpha, theta, kappa), (mu, gamma, rho or 0, -)
};

// Per-step parameters, derived on the GPU from the crystal's radius so growth
// never depends on how fast the CPU reads results back.
struct Cur {
  origin: u32,
  activeR: u32,
  _p0: u32,
  _p1: u32,
  beta: f32,
  alpha: f32,
  theta: f32,
  kappa: f32,
  mu: f32,
  gamma: f32,
  rho: f32,          // vapour held in the reservoir this step
  _p3: f32,
};

struct Step {
  index: u32,
};

// Stats slots (u32).
const ST_RADIUS = 0u;
const ST_CELLS = 1u;
const ST_DONE = 2u;       // 1 once growth is frozen
const ST_GROW_STEP = 3u;  // last step the radius increased
const ST_DONE_STEP = 4u;  // growth step at which growth froze (or will, during grace)
const ST_RINGS = 5u;      // 4 slots: step each ring radius was reached
const ST_LAST_R = 9u;
const ST_HELD = 10u;      // steps spent waiting for the player (not counted as growth time)
const ST_COUNT = 16u;
