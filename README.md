# J&J Coastal Complete website

This repository holds the website for **J&J Coastal Complete Project Management Services** in Madeira Beach, Florida.

It is a plain HTML and CSS site with no build step. Every file here is served exactly as it is.

## What's in it

- `index.html`: the home page
- `services/`: the services overview and one page for each service (handyman, mobile mechanic, boat and jet ski mechanic, cleaning, junk removal, dump trailer rental, storm and FEMA restoration)
- `areas/`: the service-areas overview and one page for each town served
- `contact/`: the contact page
- `404.html`: the page shown when an address doesn't exist
- `styles.css`: the shared look of every page (colors, fonts, layout)

## Viewing it

The live site is https://jjcoastalcomplete.pro (also at https://j-j-coastal-complete.pages.dev). Links use site-root paths (like `/services/`), so to look at the files locally, run `python3 -m http.server` in this folder and open http://localhost:8000.

## How changes go live

1. **The code:** the whole site lives in this repo.
2. **Hosting:** the Cloudflare Pages project `j-j-coastal-complete` is connected to this repo and watches it. There is no build step: the repository root is published as is.
3. **Changes:** edits are made on a side branch. Cloudflare builds a preview for each branch at `https://<branch-name>.j-j-coastal-complete.pages.dev`.
4. **Review:** the preview is checked and approved.
5. **Live:** the branch is merged into `main`, and Cloudflare publishes it to https://jjcoastalcomplete.pro on its own.

## Google

- `robots.txt` lets search engines crawl every page and points them to the sitemap.
- `sitemap.xml` lists every page at https://jjcoastalcomplete.pro. When a page is added, add it here too.

## AI search (ChatGPT, Google AI answers, Perplexity, Claude, Copilot)

- `llms.txt` is a short plain-text guide to the business for AI tools: key facts, prices, hours, service areas and a link to every page.
- `llms-full.txt` is the same guide plus every page's questions and answers.
- Both are built from the pages themselves. After adding or changing pages, rebuild them with `python3 build_llms.py .` (scripts kept in the project files under `website-scripts/`).
- Every service, area and home page has a questions-and-answers section, and the same questions are in each page's FAQ schema. `more_faqs.py` adds the standard ones (come to me, price, areas, hours, emergencies, who does the work) to any new page.
- `robots.txt` names the main AI crawlers and lets all of them in.
- The long hex-named `.txt` file at the root is the IndexNow key. It lets the site tell Bing (which feeds ChatGPT search and Copilot) about new or changed pages. Don't delete or rename it.

## Private CRM (/crm/)

- `/crm/` is a private, sign-in-only CRM for leads, customers, jobs and quotes, follow-ups and notes. It is not linked from the public site, is marked `noindex`, and every page and data call needs a signed-in session.
- Code: `functions/crm/` (routes) and `crm-lib/` (server, lead saving, screens). After editing anything in `crm-lib/src/`, run `python3 -I crm-lib/build.py` to rebuild `crm-lib/ui.js`.
- Data: Cloudflare D1 database `jj-coastal-crm`, bound as `DB` in `wrangler.toml`. Table layout: `crm-lib/schema.sql`.
- The job request forms and the emergency form also save each request as a lead (`crm-lib/leads.js`). The visitor sees the same thing as before.
- First sign-in uses a one-time setup code at `/crm/setup`; after that, people are added under Settings in the CRM.
