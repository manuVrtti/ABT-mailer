# Klymb Mail Intelligence implementation plan

1. Add the Klymb Studio within Marketing. Reuse the Responses API transport, server actions, brand permissions and hashed unsubscribe URLs. Generate structured copy and render it through tested Klymb templates. Save versioned studio drafts and let users edit or regenerate one section.
2. Validate email source, personalization, link syntax and approved URL destinations, visible HTML and plain-text equivalence, and tracking expectations. Sandbox the preview and block failing drafts from going to test or production.
3. Use the existing Inbox Check models and Gmail read-only OAuth. Add an operator-managed allowlist, recoverable send records, placement and received MIME evidence, and SES job correlation for delivery, bounce and complaint events.
4. Compare observed results across the same test accounts. Propose a candidate that changes one variable. Allow a bounded run of automatic seed tests. Keep test history and report missing or inconclusive observations distinctly.
5. Surface studio drafts, styles, editor, preview, QA, inbox setup, experiment history and approval inside Marketing. Create an ordinary campaign draft and enforce admin approval against the final outbound content and audience configuration before launch.
6. Apply migrations to a disposable database and run tests, lint, typecheck and production build with a mock email provider. Rehearse OAuth, actual placement and SES event correlation only on an authorized development environment.
