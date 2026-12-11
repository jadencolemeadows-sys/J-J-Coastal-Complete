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

## App

The site installs as an app on phones and computers (a "progressive web app"). There is no App Store listing; people add it from the website.

- `manifest.webmanifest`: the app's name, colors, icons and shortcuts (Emergency, Prices, Contact).
- `assets/app/`: app icons built from the J&J logo. `favicon.ico` and `apple-touch-icon.png` sit at the root.
- `sw.js`: keeps pages a visitor has opened available offline and shows `/offline/` (with the phone number) otherwise. Change `VERSION` in it to clear every phone's saved copies. If `styles.css?v=` changes, update the same line in `PRECACHE`.
- `app.js`: registers `sw.js` and shows a small "Get the app" tip on phones once; closing it hides it for 45 days.
- `/app/`: install steps for iPhone, Android and computers. Linked from every page's footer. Share `jjcoastalcomplete.pro/app/` with customers.
