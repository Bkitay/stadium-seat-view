# Security

- The repository holds no passwords, keys, tokens or personal data. There is no server: the ticketing connection
  runs in the browser, through messages between the ticketing site's page and the embedded view.
- **Embedding.** In embed mode (`?embed=1`) the view only accepts messages from its parent window: from the parent's
  origin when the stadium's `embed.allowedOrigins` is empty, otherwise only from the listed origins. Replies go only
  to an accepted origin (never `*`).
  Every incoming value is checked for type and range and is never written to the page as HTML.
- **Live data.** Real prices and availability (`seatview:inventory`) are accepted only from `embed.allowedOrigins`
  or the view's own site. With an empty list another site can embed the view, select seats and change language or
  time, but cannot change the data or remove the "sample data" labels. When going live with a ticketing partner,
  add its origin to `allowedOrigins`. If the partner page sends `Referrer-Policy: no-referrer`, messaging also needs
  `allowedOrigins`. In production, also restrict who may frame the view with a
  `Content-Security-Policy: frame-ancestors <ticketing site>` header.
- **Analytics.** Events contain no names, emails, phone numbers, IP addresses or cookies. Each page load creates a
  random session ID that is not stored. Visitors with Do Not Track enabled are not counted. The upload endpoint can
  only come from the stadium definition, never from the URL.
- **Reporting.** If you find a vulnerability, please report it privately through GitHub's security advisory
  ("Report a vulnerability") on this repository rather than in a public issue.
