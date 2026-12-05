# Dashboard Test Prompts

Four graduated prompts for verifying the dashboard generation pipeline end-to-end. Each prompt is paired with the dashboard payload shape you should expect back so a tester can quickly tell whether the model honored the request and whether the schema validator (Zod, frontend) accepted the response.

For all prompts:
- Set the chat **Output Format** selector to **Dashboard** before sending.
- Upload the referenced CSV(s) first via the **Documents** page so the retriever has them.
- The `dashboard_id` in the response will always be `dash-<8-char-id>`. The exact id, executive-summary wording, and array ordering are not asserted here — only structure, widget types, and which fields must be present and roughly correct.

---

## Prompt 1 — Single CSV, Time-Series Trend (simplest)

**Files needed:** `01_monthly_sales_2025.csv`

**Prompt to paste into chat:**

> Using the 2025 monthly sales data, build a dashboard that shows revenue by month as a line chart, plus a KPI for total annual revenue and a KPI for total units sold. Title the dashboard "2025 Sales Performance".

**Expected dashboard payload (shape):**

```json
{
  "type": "dashboard",
  "id": "dash-xxxxxxxx",
  "title": "2025 Sales Performance",
  "executiveSummary": "<1-2 sentence summary of 2025 revenue trend>",
  "widgets": [
    {
      "id": "kpi-total-revenue",
      "type": "kpi",
      "title": "Total Annual Revenue",
      "value": "$3,167,100",
      "trend": "up"
    },
    {
      "id": "kpi-total-units",
      "type": "kpi",
      "title": "Total Units Sold",
      "value": "21,514",
      "trend": "up"
    },
    {
      "id": "chart-monthly-revenue",
      "type": "chart",
      "chartType": "line",
      "title": "Monthly Revenue",
      "xKey": "month",
      "yKey": "revenue_usd",
      "data": [
        { "month": "2025-01", "revenue_usd": 182400 },
        { "month": "2025-02", "revenue_usd": 198750 }
      ]
    }
  ],
  "layout": { "type": "grid", "columns": 2 }
}
```

**Pass criteria:**
- `widgets` array contains exactly one `chart` (chartType `line` or `area`) and at least two `kpi` widgets.
- KPI values match the source within ±2% (model may round/aggregate differently).
- Line chart `data` has 12 entries, one per month.
- Schema validator accepts the response (no `dashboard_error`).

---

## Prompt 2 — Single CSV, Multi-Widget Mix (KPIs + chart + table)

**Files needed:** `02_product_revenue_q3.csv`

**Prompt to paste into chat:**

> Build a Q3 product performance dashboard from the product revenue file. Include: (1) a KPI for total Q3 revenue, (2) a KPI for total units sold, (3) a bar chart showing revenue per product, (4) a doughnut chart showing revenue share by category, and (5) a table listing every product with its category, units, revenue, and margin. Use a 2-column grid.

**Expected dashboard payload (shape):**

```json
{
  "type": "dashboard",
  "id": "dash-xxxxxxxx",
  "title": "<Q3 product-related title>",
  "executiveSummary": "<summary mentioning SaaS dominance and margin contrast>",
  "widgets": [
    { "id": "kpi-q3-revenue", "type": "kpi", "title": "Total Q3 Revenue", "value": "$3,654,500" },
    { "id": "kpi-q3-units", "type": "kpi", "title": "Total Units Sold", "value": "20,462" },
    {
      "id": "chart-revenue-by-product",
      "type": "chart",
      "chartType": "bar",
      "title": "Revenue by Product",
      "xKey": "product_name",
      "yKey": "revenue_usd",
      "data": [
        { "product_name": "Atlas Pro Subscription", "revenue_usd": 964000 }
      ]
    },
    {
      "id": "chart-category-share",
      "type": "chart",
      "chartType": "doughnut",
      "title": "Revenue Share by Category",
      "data": [
        { "category": "SaaS", "revenue_usd": 2477500 },
        { "category": "Services", "revenue_usd": 709000 },
        { "category": "Support", "revenue_usd": 468000 }
      ]
    },
    {
      "id": "table-products",
      "type": "table",
      "title": "Q3 Product Detail",
      "headers": ["Product", "Category", "Units", "Revenue (USD)", "Margin %"],
      "rows": [
        ["Atlas Pro Subscription", "SaaS", 4820, 964000, 72.4]
      ]
    }
  ],
  "layout": { "type": "grid", "columns": 2 }
}
```

**Pass criteria:**
- At least 5 widgets present spanning all four widget types: `kpi`, `chart` (bar), `chart` (doughnut or pie), `table`.
- Layout grid is `columns: 2`.
- Table has 5 columns and 8 rows (one per product).
- Doughnut/pie aggregates to 3 categories totaling roughly $3.65M.
- Schema validator accepts the response.

---

## Prompt 3 — Cross-CSV Synthesis (multi-source reasoning)

**Files needed:** `03_regional_quarterly_performance.csv` AND `10_marketing_channel_roi.csv`

**Prompt to paste into chat:**

> Combine the regional quarterly performance data with the marketing channel ROI data into a single executive dashboard. Show: (a) a grouped bar chart of revenue by region per quarter, (b) a bar chart of ROI by marketing channel, (c) a KPI for total revenue across all regions for the year, (d) a KPI for total marketing spend, and (e) a KPI showing the implied blended marketing-revenue ratio. Three-column grid. Title it "Growth and Efficiency Snapshot".

**Expected dashboard payload (shape):**

```json
{
  "type": "dashboard",
  "id": "dash-xxxxxxxx",
  "title": "Growth and Efficiency Snapshot",
  "executiveSummary": "<summary tying regional growth to marketing efficiency>",
  "widgets": [
    {
      "id": "kpi-total-revenue",
      "type": "kpi",
      "title": "Total Revenue (All Regions, 2025)",
      "value": "$14,072,000",
      "trend": "up"
    },
    {
      "id": "kpi-total-marketing-spend",
      "type": "kpi",
      "title": "Total Marketing Spend",
      "value": "$560,000"
    },
    {
      "id": "kpi-marketing-ratio",
      "type": "kpi",
      "title": "Marketing Spend / Revenue",
      "value": "4.0%",
      "trend": "neutral"
    },
    {
      "id": "chart-regional-revenue",
      "type": "chart",
      "chartType": "bar",
      "title": "Revenue by Region per Quarter",
      "xKey": "quarter",
      "yKey": ["North America", "EMEA", "APAC", "LATAM"],
      "data": [
        { "quarter": "Q1 2025", "North America": 1240000, "EMEA": 892000, "APAC": 612000, "LATAM": 284000 }
      ]
    },
    {
      "id": "chart-channel-roi",
      "type": "chart",
      "chartType": "bar",
      "title": "ROI by Marketing Channel",
      "xKey": "channel",
      "yKey": "roi_pct",
      "data": [
        { "channel": "Email Marketing", "roi_pct": 680.9 }
      ]
    }
  ],
  "layout": { "type": "grid", "columns": 3 }
}
```

**Pass criteria:**
- Layout grid is `columns: 3`.
- At least 3 KPI widgets and 2 chart widgets present.
- Grouped bar uses an array `yKey` covering all four regions OR pivots the data so each region is a column key.
- Numeric KPIs are within ±5% of expected (model may interpret aggregations slightly differently).
- Both source CSVs are referenced in the executive summary or KPI titles.
- Schema validator accepts the response (no `dashboard_error`).

> **Why this is the hardest test:** The model has to retrieve from two different documents, perform aggregation across both, and emit a coherent multi-section dashboard. If it produces a dashboard from only one CSV, retrieval is biased; if it returns `dashboard_error`, the JSON schema or generation budget needs review.

---

## Prompt 4 — Multi-Dimensional / Specialty Chart Type (radar)

**Files needed:** `04_employee_satisfaction_survey.csv`

**Prompt to paste into chat:**

> Visualize the employee satisfaction survey as a radar chart comparing Engineering, Sales, and Support across all eight dimensions. Add a KPI showing which department has the highest average score and which has the lowest. Add a short text widget summarizing the most striking gap.

**Expected dashboard payload (shape):**

```json
{
  "type": "dashboard",
  "id": "dash-xxxxxxxx",
  "title": "<survey-related title>",
  "executiveSummary": "<summary of the cross-department comparison>",
  "widgets": [
    {
      "id": "chart-satisfaction-radar",
      "type": "chart",
      "chartType": "radar",
      "title": "Satisfaction by Dimension",
      "xKey": "dimension",
      "yKey": ["engineering", "sales", "support"],
      "data": [
        { "dimension": "Compensation", "engineering": 3.8, "sales": 4.2, "support": 3.4 }
      ]
    },
    {
      "id": "kpi-highest-dept",
      "type": "kpi",
      "title": "Highest Average Score",
      "value": "Engineering (3.84)",  // or "Marketing (3.85)" if the model includes all 5 departments
      "trend": "up"
    },
    {
      "id": "kpi-lowest-dept",
      "type": "kpi",
      "title": "Lowest Average Score",
      "value": "Support (3.40)",
      "trend": "down"
    },
    {
      "id": "text-summary",
      "type": "text",
      "title": "Key Insight",
      "content": "Support scores significantly lower than other departments on Tools and Resources and Career Growth, suggesting investment opportunities."
    }
  ],
  "layout": { "type": "grid", "columns": 2 }
}
```

**Pass criteria:**
- Exactly one `chart` widget with `chartType: "radar"`.
- Radar `yKey` is an array of length 3 covering Engineering, Sales, and Support (in any order).
- Two `kpi` widgets identifying the high and low departments. The lowest is unambiguously **Support** (≈ 3.40). The highest depends on scope: across **all five** departments in the source data, Marketing edges out Engineering (3.85 vs 3.84); restricted to the **three departments compared in the radar** (Engineering, Sales, Support), the highest is Engineering (3.84). Either answer is acceptable provided the value is consistent with the chosen scope.
- One `text` widget present with a non-empty `content` string.
- Schema validator accepts the response.

---

## What Counts as a Failure

A test prompt is considered failing if **any** of these occur:
- The response comes back with `dashboard_error` non-null (UI shows the raw-text fallback).
- The JSON parses but is missing required widget types from the prompt's expectations.
- KPI numeric values are off by more than the tolerance noted per prompt.
- Widget `data` arrays are empty when they shouldn't be (often a sign the retriever didn't find the CSV).
- A specifically requested `chartType` (e.g., `radar` in Prompt 4) is silently swapped for a different one.

When a prompt fails, capture: the request body sent to `/api/query`, the `answer` string from the response, and the rendered Zod errors (if any). That triple is enough to triage whether the issue is retrieval, generation, or validation.
