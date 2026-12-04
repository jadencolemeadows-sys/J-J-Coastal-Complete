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
