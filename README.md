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

Open `index.html` in any web browser. The pages are written to be hosted at https://jj-coastal-complete.pages.dev/ (Cloudflare Pages), and their search-engine tags point there.

## Publishing

Every change saved to the `main` branch is published to Cloudflare Pages by the workflow in `.github/workflows/deploy.yml`. It needs two repository secrets, `CLOUDFLARE_API_TOKEN` (a Cloudflare API token with Cloudflare Pages: Edit) and `CLOUDFLARE_ACCOUNT_ID`. Until they are added, the workflow runs but skips publishing.
