// Shortcuts on the "Who's shopping?" screen, so a reviewer can try each case in one click.
// They are the seed customers (server/prisma/seed-data/customers.json); any other email works too.
export const demoCustomers = [
  {
    email: 'alice@example.com',
    name: 'Alice Morgan',
    note: 'UK, pays in GBP · 2 coupons + 1 expired',
  },
  { email: 'sean.murphy@example.ie', name: 'Seán Murphy', note: 'Ireland, pays in EUR · 23% VAT' },
  { email: 'conor.byrne@example.ie', name: 'Conor Byrne', note: 'Ireland, but pays in GBP' },
  {
    email: 'priya.shah@example.co.uk',
    name: 'Priya Shah',
    note: 'UK, but pays in EUR · no coupons',
  },
  { email: 'tom.clarke@example.com', name: 'Tom Clarke', note: 'UK, GBP · 50% loyalty coupon' },
];
