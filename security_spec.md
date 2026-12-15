# Games Sale Cheap — Security Specification & Threat Model

## 1. Data Invariants
1. **Admin Authority**: Only verified admins (`request.auth.token.email_verified == true` and either bootstrapped owner email `ks5897128@gmail.com` or an existing `/admins/{uid}` document) may create, modify, or delete games in `/games/{gameId}` or update `/settings/{settingId}`.
2. **Pricing Integrity**: `salePriceInr` must always be a positive number (`>= 1` and `<= 500000`), and `originalPriceInr` must be `>= salePriceInr`.
3. **Order PII Isolation**: Customer `orders` contain PII (`customerName`, `customerEmail`, `customerWhatsapp`, `utrNumber`). Only verified admins can `get`, `list`, `update`, or `delete` `/orders/{orderId}`. Buyers can only `create` new orders in initial `pending_verification` state.
4. **Temporal & ID Integrity**: All document IDs must satisfy `^[a-zA-Z0-9_-]+$` (`<= 128` chars), and all `createdAt` / `updatedAt` timestamps must match `request.time`.
5. **Strict Schema Enforcement**: Every write must pass `hasOnly(...)` key allowlists and explicit field type/size bounds.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Price Tampering**: Anonymous user attempts `updateDoc` on `/games/gta-v` setting `salePriceInr: 1` -> **DENIED**.
2. **Non-Admin Logged-In Catalog Write**: Random Google-authenticated buyer tries to add or edit a game in `/games/{id}` -> **DENIED**.
3. **Unverified Email Admin Spoof**: Token has `email: "ks5897128@gmail.com"` with `email_verified: false` attempting write -> **DENIED**.
4. **Shadow Field Injection on Game**: Admin attempts to write extra unknown field `isHacked: true` -> **DENIED** by `keys().hasOnly(...)`.
5. **Negative / Inverted Pricing**: Writing `salePriceInr: -50` or `originalPriceInr < salePriceInr` -> **DENIED** by `isValidGame`.
6. **Order PII Enumeration (`list`)**: Non-admin authenticated or unauthenticated client queries `/orders` -> **DENIED**.
7. **Order Single-Doc Read (`get`)**: Non-admin reads `/orders/ord_1234` -> **DENIED**.
8. **Order Pre-Delivered Status Bypass**: Buyer creates an order with `status: "delivered"` instead of `"pending_verification"` -> **DENIED**.
9. **UTR Script / Oversized Payload**: Order `utrNumber` contains `<script>` or exceeds 32 chars -> **DENIED** by regex & length check.
10. **Path Variable Poisoning**: Document ID contains 200+ characters or `/` or `.` -> **DENIED** by `isValidId()`.
11. **Backdated Timestamp Spoofing**: Order `createdAt` set to a client-supplied past date instead of `request.time` -> **DENIED**.
12. **Self-Assigned Admin Escalation**: Regular signed-in user writes `/admins/$(uid)` with `role: "owner"` -> **DENIED**.
