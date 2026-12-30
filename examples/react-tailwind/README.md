# Figma → React + Tailwind

Prvi konkretan prenos Design Bridge ekrana u kod. Izvor je Figma frame `5:20`, a izvezeni podaci i referentna slika nalaze se u `../../output/handoff-starter` na ovom računaru.

```powershell
npm ci
npm run dev
```

Otvori http://127.0.0.1:5173. Potreban je Node koji podržava Vite 8 (provereno sa Node 25.2.1).

- `src/DesignPreview.jsx`: komponente `Button` i `DesignPreview`, bez zavisnosti od Vite-a ili routera. `Button` prihvata `variant="primary"` ili `variant="secondary"`, `children`, `disabled`, `onClick` i ostala HTML button svojstva.
- `src/main.jsx`: demonstracioni panel sa React stanjem. Menja varijantu, tekst, akcentnu boju i prikazuje klik. To su demo interakcije; Figma referenca nije definisala poslovnu logiku.
- `src/figma`: tokeni stvarno izvezeni iz dokumenta i mapa Figma ID-jeva. Originalna druga Figma varijanta se zove `secundary`; javni React prop koristi `secondary`, uz mapiranje u `source-map.json`.
- `src/styles.css`: Tailwind v4 i čitljivi aliasi (`bg-accent`, `text-ink`) povezani sa izvezenim tokenima. Inter je lokalni font iz `@fontsource-variable/inter`.

Referentni desktop frame ima širinu 1040 px. Na manjim širinama raspored koristi fleksibilnu širinu, prelamanje i manju tipografiju/padding. Mobilni raspored je implementaciona odluka: nije tvrdnja da je postojao zaseban mobilni Figma frame.

## Provera

```powershell
npm test
npm run build
```

Test koristi Node assert, React server rendering i već instalirani Vite; proverava varijante, HTML escaping, promenjen tekst i semantičke kontrole. Browser provera obuhvata poređenje sa Figma slikom, promenu varijante/teksta/boje, reset i male širine. Snimci su u `../../output/playwright`.

## Korišćenje u postojećem React ili Next.js projektu

Prenesi `DesignPreview.jsx`, potrebne tokene i theme aliase u postojeći projekat sa Tailwind v4. Globalne CSS import-e uklopi u njegov stylesheet. U Next.js App Router-u uvezi globalni stylesheet kroz `app/layout.jsx`; font možeš zameniti postojećim `next/font` rešenjem projekta.

Statički `DesignPreview` ne zahteva client komponentu. Interaktivni panel ili roditelj koji koristi React state i event handlere treba da bude client komponenta. `main.jsx` je ulaz za Vite primer i ne kopira se kao Next stranica.

Paket `handoff` može poslužiti i za implementaciju običnog HTML/CSS ili React/Next sa vanilla CSS-om. Ovaj folder konkretno implementira React + Tailwind; univerzalni konverter za sve frameworke nije deo primera.

Kod se ručno/agentski prilagođava nakon novih Figma izmena. Novi handoff folder služi za poređenje, pa postojeće izmene u kodu ostaju sačuvane. Promene u browser panelu ne menjaju Figma dokument.
