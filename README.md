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

## How changes go live

1. **The code:** the whole site lives in this repo.
2. **Hosting:** Cloudflare Pages (project `jj-coastal-complete`) is fed by this repo through the workflow in `.github/workflows/deploy.yml`.
3. **Changes:** edits are made on a side branch. Each push to that branch builds a preview at `https://<branch-name>.jj-coastal-complete.pages.dev`.
4. **Review:** the preview is checked and approved.
5. **Live:** the branch is merged into `main`, and the push to `main` publishes it at https://jj-coastal-complete.pages.dev.

The workflow needs one repository secret, `CLOUDFLARE_API_TOKEN` (a Cloudflare API token with Cloudflare Pages: Edit). Add `CLOUDFLARE_ACCOUNT_ID` too only if that token can reach more than one Cloudflare account. Until the token is added, the workflow runs but skips publishing.
