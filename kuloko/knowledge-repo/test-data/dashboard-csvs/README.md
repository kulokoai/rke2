# Dashboard / Charting Test Data

Ten small CSV fixtures designed to exercise every widget and chart type the dashboard pipeline supports (`chart` with `bar`/`line`/`pie`/`area`/`doughnut`/`radar`, plus `kpi`, `table`, and `text` widgets — see `knowledge-repo/contracts/generated-dashboard-output-format.md`).

These files are **upload fixtures**, not runtime app assets. They live under `knowledge-repo/` so they are versioned with operational docs and can be uploaded through the standard `/documents` upload flow during manual QA.

## How to Use

1. Start the appliance and sign in.
2. Open the **Documents** page and upload one or more of the CSVs from this folder.
3. Wait for ingestion to complete (the file shows up in the documents list).
4. Open chat, switch the **Output Format** selector to **Dashboard**, and run one of the prompts in [`test-prompts.md`](./test-prompts.md).
5. Inspect the rendered dashboard against the "Expected output" section of each prompt.

> Tip: For cross-file prompts (Prompt 3) upload the CSVs in question first so the RAG retriever has both available before you ask the question.

## File Index

| # | File | Rows | Shape | Best-fit widgets |
|---|------|-----:|-------|------------------|
| 1 | `01_monthly_sales_2025.csv` | 12 | Time-series (one row per month) | `line`, `area`, `kpi` |
| 2 | `02_product_revenue_q3.csv` | 8 | Categorical with 1 metric per category | `bar`, `pie`, `doughnut`, `table` |
| 3 | `03_regional_quarterly_performance.csv` | 16 | Two-dimensional (region × quarter) | grouped/stacked `bar`, `line` per region |
| 4 | `04_employee_satisfaction_survey.csv` | 8 | Multi-attribute scores per category | `radar`, `bar` |
| 5 | `05_website_traffic_daily.csv` | 30 | Daily time-series with multiple metrics | `line`, `area`, `kpi` |
| 6 | `06_customer_segments.csv` | 5 | Categorical with several metrics | `pie`, `doughnut`, `kpi`, `table` |
| 7 | `07_support_tickets_log.csv` | 25 | Transactional log (one row per ticket) | `table`, `kpi`, `bar` aggregates |
| 8 | `08_expense_categories_yoy.csv` | 7 | Year-over-year comparison | grouped `bar`, `kpi` |
| 9 | `09_inventory_stock_levels.csv` | 15 | SKU-level with status flags | `table`, `bar`, `kpi` |
| 10 | `10_marketing_channel_roi.csv` | 6 | Channels × spend / leads / CAC / ROI | mixed `bar` + `kpi` + `table` |

## Per-File Detail

### 1. `01_monthly_sales_2025.csv`
- **Subject:** SaaS company monthly sales for calendar year 2025.
- **Columns:** `month` (YYYY-MM), `revenue_usd`, `units_sold`, `gross_profit_usd`.
- **Story:** Steady upward growth with a small Apr/Jul dip; clean monotonic-ish trend ideal for a single line chart and a few year-total KPIs.

### 2. `02_product_revenue_q3.csv`
- **Subject:** Q3 2025 revenue broken down by product line.
- **Columns:** `product_name`, `category` (SaaS / Services / Support), `units_sold`, `revenue_usd`, `gross_margin_pct`.
- **Story:** SaaS dominates revenue, Services has lower margin, Support sits in between — drives clear bar / pie / doughnut comparisons and a margin-vs-revenue tension callout.

### 3. `03_regional_quarterly_performance.csv`
- **Subject:** Quarterly revenue, new-customer counts, and YoY growth across four regions.
- **Columns:** `region`, `quarter`, `revenue_usd`, `new_customers`, `growth_pct_yoy`.
- **Story:** APAC fastest-growing, NAM largest, LATAM smallest. Two-dimensional shape exercises grouped bars and multi-series lines.

### 4. `04_employee_satisfaction_survey.csv`
- **Subject:** HR engagement survey — 1-to-5 scores across 8 dimensions for 5 departments.
- **Columns:** `dimension`, plus one numeric column per department (`engineering`, `sales`, `marketing`, `support`, `operations`).
- **Story:** Engineering rates Tools/Resources highest, Sales rates Compensation highest, Support is consistently lowest — perfect radar shape.

### 5. `05_website_traffic_daily.csv`
- **Subject:** 30 consecutive days of website analytics.
- **Columns:** `date`, `sessions`, `pageviews`, `bounce_rate_pct`, `avg_session_duration_sec`.
- **Story:** Clear weekday / weekend cyclicity, sessions trending up across the month. Drives multi-metric line/area charts and rollup KPIs (totals, averages, week-over-week deltas).

### 6. `06_customer_segments.csv`
- **Subject:** Customer base broken down by commercial segment.
- **Columns:** `segment`, `customer_count`, `total_revenue_usd`, `avg_lifetime_value_usd`, `churn_rate_pct`.
- **Story:** Highlights the classic inverse — Enterprise has few customers but huge LTV/low churn; Trial-Only has many users but zero revenue.

### 7. `07_support_tickets_log.csv`
- **Subject:** Helpdesk ticket log from October 2025.
- **Columns:** `ticket_id`, `opened_date`, `status` (resolved / in-progress / open), `priority` (critical / high / medium / low), `category`, `resolution_hours`, `satisfaction_score`.
- **Story:** Mostly resolved with a few in-progress / open. Critical tickets resolve fastest. Drives a tabular view plus aggregate KPIs and a per-category bar chart.

### 8. `08_expense_categories_yoy.csv`
- **Subject:** Year-over-year operating expense by category.
- **Columns:** `category`, `year_2024_usd`, `year_2025_usd`, `change_pct`.
- **Story:** Two categories shrunk (Office, Professional Services); five grew. Cloud Infrastructure jumped +46%. Ideal for a grouped bar comparison and a "biggest mover" KPI.

### 9. `09_inventory_stock_levels.csv`
- **Subject:** SKU-level on-hand inventory across three warehouses.
- **Columns:** `sku`, `product_name`, `warehouse`, `on_hand_units`, `reorder_point`, `unit_cost_usd`, `status` (healthy / low / critical).
- **Story:** Mix of healthy, low, and critical stock; multi-warehouse. Drives a status-grouped bar plus a sortable table of items below reorder point.

### 10. `10_marketing_channel_roi.csv`
- **Subject:** Marketing channel performance for the period.
- **Columns:** `channel`, `spend_usd`, `leads`, `customers_won`, `cac_usd`, `revenue_attributed_usd`, `roi_pct`.
- **Story:** Email Marketing has the best ROI and lowest CAC; Webinars/Events the worst. Total spend, total revenue, and weighted-average ROI work well as KPIs alongside a per-channel bar chart.

## Notes for Contributors

- Keep each file under ~50 rows. The point is to verify chart rendering and prompt comprehension, not to stress-test ingestion.
- Use ASCII-only characters in headers and values; avoid currency symbols inside cells (use `_usd` suffix in column names instead).
- If you add a file, append a row to the **File Index** table above and add a per-file detail section.
- If you change a file's columns, update any prompts in [`test-prompts.md`](./test-prompts.md) that reference it.
