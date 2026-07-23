# [Plan] Multi-Timeframe Ichimoku Kumo Cloud Breakout & Holding Strategy Plan

## Overview
This document specifies the technical design, indicator math, backtesting framework, and execution pipeline for the **Multi-Timeframe Ichimoku Kinko Hyo Cloud Strategy (일목균형표 3타임프레임 동시 구름대 상한 홀딩 전략)**.

The strategy targets strong trend continuity by requiring **Daily (1D), 4-Hour (4H), and 1-Hour (1H)** candles to simultaneously trade above their respective Kumo Clouds, holding the position continuously until the 1-Hour Close breaks below the 1-Hour Cloud.

---

## User Review Required

> [!IMPORTANT]
> **Key Strategy Highlights & Logic:**
> 1. **Multi-Timeframe Filter (MTF Alignment):**
>    * **1D (일봉):** Price > Daily Kumo Cloud Top (`Max(SpanA, SpanB)`).
>    * **4H (4시간봉):** Price > 4H Kumo Cloud Top.
>    * **1H (1시간봉):** Price > 1H Kumo Cloud Top.
> 2. **Holding & Exit Rule (1시간봉 종가 홀딩 & 청산):**
>    * **Hold:** Maintain long position while `1H Close >= 1H Kumo Cloud Top`.
>    * **Exit:** Trailing stop triggered immediately when `1H Close < 1H Kumo Cloud Bottom` (or Top).

---

## Strategy Math & Technical Parameters

### 1. Standard Ichimoku Parameters
* **Tenkan-sen (전환선):** $(9\text{-period High} + 9\text{-period Low}) / 2$
* **Kijun-sen (기준선):** $(26\text{-period High} + 26\text{-period Low}) / 2$
* **Senkou Span A (선행스팬 1):** $(Tenkan + Kijun) / 2$, shifted $+26$ periods ahead
* **Senkou Span B (선행스팬 2):** $(52\text{-period High} + 52\text{-period Low}) / 2$, shifted $+26$ periods ahead
* **Kumo Cloud Top (구름대 상단):** $\text{KumoTop} = \max(\text{SenkouSpanA}, \text{SenkouSpanB})$
* **Kumo Cloud Bottom (구름대 하단):** $\text{KumoBottom} = \min(\text{SenkouSpanA}, \text{SenkouSpanB})$

---

## Execution Rules & State Machine

```
              ┌──────────────────────────────────────────────┐
              │ 1D Close > 1D KumoTop AND                    │
              │ 4H Close > 4H KumoTop AND                    │
              │ 1H Close > 1H KumoTop                        │
              └──────────────────────┬───────────────────────┘
                                     │ (Trigger Entry Signal)
                                     ▼
                            ┌────────────────┐
                            │   LONG ENTRY   │
                            └───────┬────────┘
                                    │
                                    ▼
                     ┌──────────────────────────────┐
                     │ Hold position while          │
                     │ 1H Close >= 1H KumoTop       │
                     └──────────────┬───────────────┘
                                    │
                                    │ (1H Close < 1H KumoTop)
                                    ▼
                            ┌────────────────┐
                            │   EXIT LONG    │
                            └────────────────┘
```

---

## Proposed System Integration

### 1. Backtesting & Strategy Engine

#### [NEW] [scripts/lib/strategies/ichimoku-mtf-strategy.mjs](file:///c:/Users/petbl/auto-video/scripts/lib/strategies/ichimoku-mtf-strategy.mjs)
- Core JS strategy module implementing multi-timeframe candle resampling, Ichimoku cloud calculation, signal generation, and trailing position holding logic.

#### [NEW] [scripts/backtest-ichimoku-mtf.mjs](file:///c:/Users/petbl/auto-video/scripts/backtest-ichimoku-mtf.mjs)
- Backtest runner script executing historical data simulation on Binance / Yahoo Finance market data (1D, 4H, 1H OHLCV).
- Outputs performance metrics: **Win Rate, Profit Factor, Max Drawdown (MDD), Sharpe Ratio, Total Net Return**.

---

## Verification Plan

### Automated Tests & Backtest Execution
1. **Strategy Unit Test:** `test/strategies/ichimoku-mtf.test.mjs`
   ```bash
   node --test test/strategies/ichimoku-mtf.test.mjs
   ```
   - Verifies Ichimoku Span A/B calculation accuracy against benchmark values.
   - Verifies MTF alignment logic (1D + 4H + 1H all above cloud).

2. **Backtest Simulation Run:**
   ```bash
   node scripts/backtest-ichimoku-mtf.mjs --symbol BTCUSDT --period 365d
   ```
   - Executes 1-year historical backtest and prints performance report table.
