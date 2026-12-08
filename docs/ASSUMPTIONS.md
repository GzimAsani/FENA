# Business assumptions

The brief leaves some rules open on purpose. These are the decisions I made, each with a short reason.
In a real team I would confirm the items marked **(PM)** with the Product Manager before release.

## Customers and identity

1. **Email identifies the customer. It is not authentication.** The email is trimmed and lower-cased before the lookup. Authentication is out of scope in the brief. Known risk: there is no authorisation, so anyone who knows an email or a customer id can see that customer's orders, and anyone who knows an order id can pay or refund it. In production the customer would come from the existing auth session, not from a typed email.
2. **Currency comes from `orderCurrency` and VAT from `deliveryCountry`, independently.** An IE customer paying in GBP is valid: they are charged GBP prices plus Irish VAT. The server always reads both from the customer record and never trusts the browser.
3. **Only GB and IE are supported.** The database only accepts these two delivery countries, and VAT rates exist only for them, so an order for any other country cannot be created.

## Products, prices and stock

4. **A product without a price in the customer's currency cannot be ordered.** The catalogue shows it as "not available in your currency" and the API rejects it.
5. **Prices are copied onto the order lines when the order is created.** Later catalogue price changes do not affect existing orders. The VAT rate is copied too.
6. **Stock is reserved when the order is created, not when it is paid.** This means a customer cannot pay for an item that someone else bought in the meantime. The reservation is released when the order expires.
7. **`allowSellingWhenOutOfStock = true` allows `inStock` to go negative.** A negative number means units on backorder, the same model Shopify uses for "continue selling when out of stock". Otherwise an order fails if stock is insufficient, and the decrement is atomic so two buyers cannot both get the last item.
8. **Quantity is a whole number from 1 to 99 per product, with at most 50 items per order request (the shop sends one per product).** Both limits are sanity limits **(PM)**, defined once in `shared/src/limits.ts`: the cart, the API and the tests all read them from there. If the same product is sent twice in one cart, the lines are merged first, so an order has one line per product.
9. **A refund does not put items back in stock automatically.** A refund returns the money, not the goods: the items may have shipped, been kept or been thrown away. Restocking belongs to a returns process, which is out of scope **(PM)**. The exception is **backordered units**: they are no longer owed, so a completed refund reduces the backorder. Stock never goes above zero this way, because if new stock arrived in the meantime, the unit may have shipped too.

## Pricing, VAT and coupons

10. **Standard VAT rates: GB 20%, IE 23%.** They live in one table in the pricing module (`VAT_RATES_BPS`, in basis points: 2000 and 2300), separate from the calculation. A rate change is a one-line change and does not affect existing orders, because each order stores the rate it was priced with.
11. **All money is integer minor units, rounded per unit:** for one unit, `discount = round(unit × pct)` → `taxable = unit − discount` → `vat = round(taxable × rate)`; a line is that times the quantity. Order totals are sums of the line values. Rounding is half-up **(PM / finance)**. HMRC's VAT Notice 700 describes both a per-line (§17.5.1) and a per-unit (§17.5.2) calculation, and for retailers (§17.6) allows each VAT calculation to be rounded up or down, but never the VAT figure down only; half-up to the nearest penny per unit fits both. Irish Revenue's rounding rules were not checked. Per unit was chosen so that **n items always cost exactly n × the price shown in the shop**: three £3.33 candles show as £4.00 each and cost £12.00. (Per line they would cost £11.99, because 20% of £9.99 rounds to £2.00 while 3 × 20% of £3.33 rounds to 3 × £0.67.) The shop window shows each unit price **including** the VAT of the customer's delivery country, because UK and Irish shops quote consumers VAT-inclusive prices.
12. **Discounts are applied before VAT.** This is the standard treatment for a discount given at the time of sale.
13. **One coupon per order.** It must belong to the ordering customer, must not be `expired`, and must not be used or reserved by another order.
14. **A coupon with a category discounts only the lines in that category. A coupon with `category: null` discounts the whole order.** A category coupon is rejected if the cart has no items in its category, so the customer is told instead of seeing a silent zero discount.
15. **Coupon codes are case-insensitive** (`welcome10` = `WELCOME10`). A code the customer does not own is reported as "not found", which does not reveal that another customer has it.
16. **Coupons are single-use.** A coupon is reserved by the order when it is created, consumed when the order is paid, and released if the order expires. It is **not** given back after a refund **(PM)**. This adds a status field to the original coupon structure.

## Payments and order lifecycle

17. **Order and payment statuses are tracked separately:**
    - Payment: `pending` → `paid` | `expired` | `cancelled`; `paid` → `refund_pending` → `refunded`
    - Order: `awaiting_payment` → `confirmed` | `cancelled` (expired, or cancelled by the customer); `confirmed` → `refunded`
18. **A failed payment attempt does not end the order.** The customer can retry until the order expires. Every attempt is recorded.
19. **Expiry: an order still unpaid 10 minutes after creation becomes `expired`.** A background worker enforces this, so no browser needs to be open. The payment endpoint also checks the deadline itself, so a delayed worker can never let a late payment through. The 10 minutes is configurable so the demo can use a shorter time. An expired order is cancelled: its stock goes back on the shelf (backorders are cancelled too) and its coupon becomes available again. The sweep runs every 15 seconds (configurable), so an order can still show `pending` for up to about 15 seconds after its deadline. That is acceptable because payment is refused after the deadline either way.
20. **The deadline applies to starting a payment. A payment that was started in time counts if the order is still waiting when the provider confirms it.** If the expiry sweeper cancelled the order first, the successful payment is refunded automatically (`late_payment_after_expiry`) and the order stays expired. The money is never kept for goods we no longer reserve. Whichever of "paid" and "expired" is saved first wins, so an order can never be both. The other option, rejecting every confirmation that arrives after the deadline, would refund customers who clicked "Pay" in time only because the provider was slow **(PM)**.
21. **One payment attempt at a time per order.** A second "Pay" while an attempt is still processing is refused (409), so a customer cannot be charged twice by double clicking or using two tabs. If the provider's answer never arrives (our API was down longer than its retries, or a job was lost), the worker reconciles: every minute it asks the provider about attempts still processing after 2 minutes and applies the answer through the same once-only path as a webhook. A late success on an order that expired meanwhile is refunded (#20).
22. **"Completed order" means "paid"**, because there is no fulfilment module. `completedOrdersCount` goes up on payment and `abandonedOrdersCount` goes up when an order ends unpaid: it expired or the customer cancelled it. Refunds do not reduce either counter **(PM)**.
23. **Refunds are full refunds only, are available for paid orders only, and are processed asynchronously** (`refund_pending` → `refunded`). There is no time limit on requesting one **(PM)**. A second request is refused with 409, and the order status stays `confirmed` until the provider confirms the refund. The mock provider's refunds always succeed; with a real provider a failed refund would be marked `failed` and handed to support.

## Notifications

24. **The confirmation email is sent after payment, asynchronously, with retries.** A delivery failure never changes the payment or order status. After the final retry fails, the notification is marked `failed` and stays visible for manual follow-up. The "we owe this customer an email" record is created in the same transaction as the payment, so it cannot be lost. Delivery is at least once: if the worker crashes after the mail server accepted the email but before recording it, the retry sends it again with the same `Message-ID`. No system can make an SMTP send and a database write a single step. Production would use an email API that accepts an idempotency key.

## Not covered by the brief

These rules are implicit in the code; they are written down so they are decisions, not accidents.

25. **No delivery costs.** An order's total is the goods plus VAT. Shipping charges, and the VAT on them, would change every total **(PM)**.
26. **Unpaid orders hold their stock for the full 10 minutes, with no limit on how many unpaid orders a customer can have.** Someone could keep a scarce product unavailable by placing orders and never paying. Options: a limit on open unpaid orders per customer, a shorter window for low-stock products, or rate limiting **(PM)**.
27. **Order actions are paying, cancelling an unpaid order, and a full refund.** Cancelling is allowed only while the order awaits payment and no payment is in progress (money may already be moving); it releases the stock and the coupon at once, like expiry. The backordered units of a paid order cannot be cancelled on their own: that would need partial refunds, out of scope in the brief **(PM)**.

## API conventions

- **Errors** always have the shape `{ "error": { "code", "message", "details?" } }`. Clients should rely on `code` (e.g. `COUPON_EXPIRED`), never on the message text.
- **400** means the request is malformed (it fails schema validation). **422** means it is valid but breaks a business rule (unknown customer in a quote, insufficient stock, expired coupon). **404** means the requested resource does not exist. **409** means the resource's current state forbids the action (paying an expired or already paid order, or paying while another payment is in progress).
- **Creating an order requires an `Idempotency-Key` header**, one per checkout attempt (e.g. a UUID generated when the checkout page opens). A retry with the same key and body returns the original order (`Idempotent-Replayed: true`) instead of creating a second one. The same key with a different body is rejected (`IDEMPOTENCY_KEY_REUSED`). Only successful responses are stored, so after a failure (e.g. sold out) the customer can change the cart and retry. Keys are deleted after 24 hours by a daily retention job; a retry a day later would create a new order.
- **Orders are listed by customer id** (`GET /customers/:id/orders`), not `?email=`, so personal data stays out of URLs and logs. **Trade-off found in review:** the seed's customer ids are sequential (`cus_001`…), so without authentication every customer's orders can be listed by trying ids. That is acceptable only because the whole demo has no authentication (#1). In production the endpoint would be `GET /me/orders`, with the customer taken from the login session, so neither an email nor an id appears in the URL, and every order endpoint would check that the order belongs to that customer.
- **A quote has no side effects.** Stock and coupons are only reserved when an order is created, so a quote can be out of date a moment later. Order creation re-checks everything inside its transaction.
