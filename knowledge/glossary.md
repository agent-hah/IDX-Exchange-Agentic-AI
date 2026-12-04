---
title: Real Estate Data Glossary
source: Written for this project in place of the Real Estate Data Analyst Primer (not publicly available). Ratio definitions match how the Week 5 market agent computes them.
---

# Real Estate Data Glossary

Plain-language definitions of the real estate and MLS terms used in this project. Where a term is computed from the IDX Exchange data, the definition says which columns are used.

## Listing and sale prices

### List Price
The asking price a seller sets for a home. In `california_sold`, `ListPrice` is the list price at the time the purchase contract was signed, which can be lower than the first asking price if the price was cut. In `rets_property`, the current asking price is `L_SystemPrice`.

### Original List Price
The very first asking price when the home was put on the market (`OriginalListPrice` in `california_sold`). Comparing it with the list price shows whether the seller reduced the price before selling.

### Close Price (Sale Price)
The price the buyer actually paid when the sale closed (`ClosePrice` in `california_sold`). It is the best measure of what homes are really worth, because asking prices are only what sellers hope to get.

### Price Reduction
A cut to the asking price while a home is on the market. In `rets_property`, `PreviousListPrice` holds the earlier asking price, so a price reduction is `PreviousListPrice` minus `L_SystemPrice`.

### Price per Square Foot ($/sq ft, PPSF)
Price divided by finished living area: `ClosePrice / LivingArea` for sold homes. It lets you compare homes of different sizes. This project skips homes listed under 200 sq ft when averaging, because those are almost always data-entry errors.

### Median vs. Average Price
The median is the middle value when all prices are sorted: half the homes sold for more, half for less. The average (mean) adds every price and divides by the count, so a few very expensive sales pull it up. Real estate reports prefer the median because it reflects a typical home.

## Market timing and pace

### Days on Market (DOM)
The number of days a home was listed before the seller accepted an offer (it went under contract). `DaysOnMarket` in both tables. Low DOM means homes are selling quickly, which usually signals strong demand; high DOM means homes are sitting. This project reports the median DOM for an area, and treats a median of 21 days or less as a seller's-market signal and 45 days or more as a buyer's-market signal.

### Cumulative Days on Market (CDOM)
Days on market added up across relistings of the same property. Some sellers withdraw and relist a home to reset its DOM; CDOM keeps counting. The IDX Exchange datasets only provide DOM.

### Months of Supply
How many months it would take to sell every home currently for sale if no new listings came on and sales continued at the recent pace: active listings divided by average monthly sales. This project uses the active count from `rets_property` and the monthly closed sales from `california_sold`. Under about 3 months is usually a seller's market, 3 to 6 is balanced, and over 6 favors buyers.

### Absorption Rate
The share of available homes that sell in a given period, for example 25% per month. It is the inverse view of months of supply: 25% per month means about 4 months of supply.

### Inventory
The number of homes actively for sale in an area at a point in time. In this project it is the count of `rets_property` rows with `L_Status = 'Active'`.

## Negotiation ratios

### List-to-Close Ratio (Sale-to-List Ratio)
How the final sale price compares with the asking price: `ClosePrice / ListPrice`, shown as a percentage. 100% means the home sold exactly at asking price; 103% means buyers paid 3% over asking (often after competing offers); 96% means buyers negotiated about 4% off. Averaged across an area, it is a quick measure of negotiating power. This project computes it from `california_sold`, ignoring ratios outside 50–150% as data errors, and treats 100% or more as a seller's-market signal and 97% or less as a buyer's-market signal.

### Original-List-to-Close Ratio
`ClosePrice / OriginalListPrice`, as a percentage. Unlike the list-to-close ratio, it also captures price cuts made before the sale, so it is usually a little lower.

### Share Sold At or Above List
The percentage of sales where `ClosePrice` was at least `ListPrice`. A high share means many homes are getting full price or more.

## Market conditions

### Seller's Market
Demand is higher than supply: homes sell quickly (low DOM), often at or above asking price (list-to-close ratio of 100% or more), and there are few months of supply. Sellers have more negotiating power.

### Buyer's Market
Supply is higher than demand: homes take longer to sell, buyers negotiate below asking price, and inventory is high (more than about 6 months of supply). Buyers have more negotiating power.

### Balanced Market
Neither side has a clear advantage: roughly 3 to 6 months of supply, with sale prices close to asking prices.

### Year-over-Year (YoY) and Month-over-Month (MoM)
YoY compares a metric with the same period a year earlier, which removes seasonal effects (spring is usually busier than winter). MoM compares with the previous month and shows short-term direction, but is noisier.

### Appreciation
An increase in property values over time, usually measured by the change in median sale price or median price per square foot.

## Comparables and valuation

### Comparables (Comps)
Recently sold homes similar to a subject property: same area, similar size, bedrooms, age and type. Agents and appraisers use comps to estimate what a home should sell for. This project's recommendation engine uses residential sales in the same city within ±20% of the home's living area over the last 6 months of data.

### Comparative Market Analysis (CMA)
A report, usually prepared by an agent, that estimates a home's value from comps, active listings and recently expired listings.

### Appraisal
An independent estimate of a home's value by a licensed appraiser, usually required by the buyer's lender. If the appraisal comes in below the agreed price, the buyer may need to renegotiate or bring more cash.

### Automated Valuation Model (AVM)
A computer-generated estimate of a property's value based on comps, property records and market trends, such as an online home-value estimate.

## Transaction process

### Escrow
A neutral third party (an escrow company or attorney) holds the buyer's deposit, documents and funds until every condition of the sale is met, then transfers the money to the seller and the title to the buyer. "In escrow" means the home is under contract and the sale is being completed; in California escrow commonly takes about 30 to 45 days.

### Earnest Money Deposit (EMD)
Money the buyer puts into escrow soon after the offer is accepted, to show the offer is serious. It is applied to the purchase at closing, and can be lost if the buyer backs out without a valid contingency.

### Contingency
A condition in the purchase contract that must be met for the sale to go through, such as an inspection, appraisal or loan contingency. If it isn't met, the buyer can usually cancel and keep the deposit.

### Closing (Close of Escrow)
The final step of a sale, when funds and the deed change hands and the sale is recorded. `CloseDate` in `california_sold` is this date.

### Purchase Contract Date
The date the seller accepted the buyer's offer (`PurchaseContractDate` in `california_sold`). Days on market usually ends here.

### Listing Contract Date
The date the seller signed the listing agreement with their agent (`ListingContractDate`), usually when the listing goes on the market.

## Listing status

### Active
The home is for sale and accepting offers.

### Pending (Under Contract)
An offer has been accepted and the sale is in escrow, but it hasn't closed yet.

### Closed (Sold)
The sale is complete and recorded. Closed sales are what `california_sold` contains.

### Withdrawn, Expired and Canceled
The home was taken off the market without selling: withdrawn (temporarily removed by the seller), expired (the listing agreement ran out) or canceled (the listing agreement ended early).

### Standard Status
The RESO-standard status value (`StandardStatus`), such as Active, Pending or Closed, which maps each MLS's local status names to a common set.

## Property and ownership terms

### Homeowners Association (HOA) Fee
A recurring fee (usually monthly) paid to a homeowners association that maintains shared areas and amenities, common for condos and townhomes. `AssociationFee` in both tables.

### Assessor's Parcel Number (APN)
The ID a county assessor gives each parcel of land for property-tax records (`ParcelNumber` in `rets_property`).

### Single-Family Residence (SFR)
A detached house on its own lot, built for one household. `SingleFamilyResidence` is the RESO property subtype value.

### Condominium (Condo)
A unit in a building or complex where the owner owns their unit and shares ownership of common areas, managed by an HOA.

### Townhouse (Townhome)
An attached home, usually on multiple floors, that shares one or more walls with neighbors; owners often own the land under their unit.

### New Construction
A newly built home sold for the first time (`NewConstructionYN` in `california_sold`).

### Lot Size
The land area of the parcel, in square feet or acres (`LotSizeSquareFeet`, `LotSizeAcres`).

### Living Area
The finished, heated living space in square feet, not counting garages or unfinished basements (`LivingArea` in `california_sold`, `LM_Int2_3` in `rets_property`).

## Investment terms

### Capitalization Rate (Cap Rate)
A rental property's annual net operating income divided by its price or value. A $1,000,000 property with $50,000 of net operating income has a 5% cap rate. Higher cap rates mean more income per dollar, usually with more risk.

### Net Operating Income (NOI)
A rental property's yearly income minus operating expenses (taxes, insurance, maintenance, management), before mortgage payments.

### Gross Rent Multiplier (GRM)
Price divided by yearly gross rent. A quick, rough way to compare rental properties.

### Cash-on-Cash Return
Yearly pre-tax cash flow divided by the cash the investor actually put in (down payment and closing costs).

## Financing terms

### Loan-to-Value (LTV)
The loan amount divided by the property's value. A $800,000 loan on a $1,000,000 home is 80% LTV (a 20% down payment).

### Debt-to-Income Ratio (DTI)
A borrower's monthly debt payments divided by gross monthly income. Lenders use it to decide how large a loan someone can afford.

### PITI
Principal, Interest, Taxes and Insurance: the four parts of a typical monthly mortgage payment.

### Jumbo Loan
A mortgage larger than the conforming loan limit set for loans that Fannie Mae and Freddie Mac can buy. Limits are higher in expensive California counties.

## MLS and data standards

### Multiple Listing Service (MLS)
A database run by local real estate organizations where brokers share their listings with each other. Most homes for sale appear in the local MLS.

### Internet Data Exchange (IDX)
The rules and data feeds that let brokers show other brokers' MLS listings on their own websites.

### RESO (Real Estate Standards Organization)
The organization that defines the standard field names and values for MLS data (the RESO Data Dictionary), such as `ListPrice`, `ClosePrice` and `DaysOnMarket`, so data from different MLSs can be combined.

### RESO Web API and RETS
Ways of delivering MLS data to other systems. RETS (Real Estate Transaction Standard) is the older format; the RESO Web API (based on OData) is the current standard.

### Trestle
Cotality's (formerly CoreLogic's) MLS data distribution platform, which delivers RESO-standard listing data. The `california_sold` table uses Trestle's RESO field names, and the listing photo URLs in `rets_property.L_Photos` point to the Trestle CDN.

### Listing Agent and Buyer's Agent
The listing agent represents the seller and lists the home (`ListAgentFullName`, or `LA1_UserFirstName`/`LA1_UserLastName` in `rets_property`). The buyer's agent represents the buyer (`BuyerAgentFirstName`, `BuyerAgentLastName`). Their brokerages are the listing office and buyer office.
