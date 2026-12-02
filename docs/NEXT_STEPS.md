# Next steps (2 Dec 2026)

## Needs you
1. **Real payment tests: skipped by you (2 Dec 2026).** Before online payments go live, add Razorpay test keys on QA and run single, mixed and bulk test-mode payments (see API_SETUP_GUIDE.md).
2. **Zone Admin: built on QA (3 Dec 2026).** Review it in the preview. To try it, a Super Admin assigns an existing test account in Admin → Zone Admins. Nobody is assigned yet.
3. **Advance booking limits.** Choose a limit per size in Admin, or leave it blank (unlimited). Today nothing is limited.
4. **Auto-confirmation in production.** It is on in QA. Production will need your approval at release.
5. **Release.** After you review the preview: apply the four migrations to production, deploy the three functions, then merge to `main`. Each step needs your approval.

## Suggested next development (not done)
- An admin screen to set Advance booking limits (the database field exists; it can be set in the table editor for now).
- A notification sender behind the outbox, once a provider and templates are approved.
- Coupons for mixed baskets, with the discount split proportionally across the two orders.
- Paginated admin orders; a performance check on a real phone and slow network; a sampled slow-request log.
- Review merging duplicate RLS SELECT policies (performance advisor), with tests.
