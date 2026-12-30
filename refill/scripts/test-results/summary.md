# Refill planner test results

- Run: 2026-12-30T02:18:06.939Z  rules 0.5.0  data: stock dashboard API (read-only) + local functions (cached)
- Orders 14094, transfers 1761, warehouses 36; load errors: none

## 1. Confirmed plans, reproduced with the stock of the same day

| Plan | Plan qty | Tool qty | Lines in both | Same qty | Only in plan | Only in tool | Sum of differences | Grade match | Tool decision | Unmatched rows |
|---|---|---|---|---|---|---|---|---|---|---|
| 12/17 Central CL | 60 | 67 | 40 | 39 | 18 | 24 | 43 | 158/212 | send | 1 |
| 12/28 K Village | 33 | 27 | 12 | 7 | 13 | 9 | 32 | - | send | 1 |
| 12/28 Central LP | 75 | 61 | 9 | 7 | 18 | 29 | 86 | 365/626 | send | 1 |
| 12/28 Paradise Park | 26 | 16 | 5 | 5 | 20 | 7 | 30 | - | send | 0 |
| 12/17 Siam Discovery | 63 | 67 | 39 | 37 | 21 | 26 | 50 | 103/136 | send | 0 |
| 12/28 Thaniya (237) | 237 | 173 | 17 | 4 | 3 | 4 | 86 | 120/174 | send | 2 |

Differences by cause (rule difference or manual adjustment). Line-by-line lists: `diff_<plan>.csv`.

- **12/17 Central CL**: rule: target months 9, quantity 1, rule: tool refills, plan did not 24, manual: no sales at this store (display / size fill) 9; rows not matched to a SKU: CP Sports Chill Towel Fuscia -
- **12/28 K Village**: rule: tool refills, plan did not 9, rule: target months 8, rule: excluded 1, quantity 5, rule: no sale since last refill 3, rule: scarce / rounding 1; rows not matched to a SKU: CP Sports Chill Towel Fuscia -
- **12/28 Central LP**: quantity 2, rule: target months 13, manual: no sales at this store (display / size fill) 3, rule: tool refills, plan did not 29, rule: excluded 2; rows not matched to a SKU: CP Sports Chill Towel Fuscia -
- **12/28 Paradise Park**: rule: target months 6, rule: no sale since last refill 3, rule: excluded 5, manual: no sales at this store (display / size fill) 6, rule: tool refills, plan did not 7; returns: plan 187, tool 144
- **12/17 Siam Discovery**: rule: target months 14, rule: tool refills, plan did not 26, manual: no sales at this store (display / size fill) 6, rule: scarce / rounding 1, quantity 2
- **12/28 Thaniya (237)**: quantity 13, rule: target months 3, rule: tool refills, plan did not 4; rows not matched to a SKU: CP Sports Chill Towel Fuscia - / Headband Studio Bule Curaco -

## 2. Allocation examples (4.5)

| Item | Expected | Channel shares x weight (since 2026-10-01) | Result |
|---|---|---|---|
| Oleno Arm Sleeve UL With Thumb Hole Black/Charcoal S | no store | event 75% x1 = 75, Thaniya 25% x0.85 = 21 | PASS (top: event) |
| CP Arm Sleeves Camo Blue | no direct store (consignees lead) | consign 71% x1 = 71, event 14% x1 = 14, Thaniya 14% x0.85 = 12 | PASS (top: consign) |
| Oleno Ultimate TNG Black/Blue 25-27 | Central LP | Central LP 75% x0.85 = 64, online 25% x1 = 25 | PASS (top: lp) |

## 3. Time

- Calculation 0.16 s (data from cache; run with --fresh to time the data load)

## Tuning: which grade unit and weights come closest to the confirmed plans

| Grade unit | Dept-own weight | Dept weight | Sum of differences (all plans) | Grade match |
|---|---|---|---|---|
| sku | 0.85 | 0.7 | 319 | 519/1148 |
| sku | 1 | 1 | 319 | 519/1148 |
| sku | 0.7 | 0.5 | 319 | 519/1148 |
| modelColor | 0.85 | 0.7 | 327 | 746/1148 |
| modelColor | 1 | 1 | 327 | 746/1148 |
| modelColor | 0.7 | 0.5 | 327 | 746/1148 |
| model | 0.85 | 0.7 | 355 | 1047/1148 |
| model | 1 | 1 | 355 | 1047/1148 |
| model | 0.7 | 0.5 | 355 | 1047/1148 |
