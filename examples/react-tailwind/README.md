# From Figma to React and Tailwind

A screen made with Design Bridge, implemented in React and Tailwind v4 from its `handoff` package. The folder has its own dependencies; the bridge does not need them.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:5173. Vite 8 needs Node.js 22.12 or newer.

- `src/DesignPreview.jsx`: the components `Button` and `DesignPreview`, independent of Vite and of a router. `Button` takes `variant="primary"` or `variant="secondary"`, `children`, `disabled`, `onClick` and the other attributes of an HTML button.
- `src/main.jsx`: a demo panel with React state that changes the variant, the text and the accent color. These interactions belong to the demo; the design defines no behavior.
- `src/figma/`: the exported tokens, and maps from Figma IDs to CSS variables and props. In Figma the second variant is spelled `secundary`; `source-map.json` maps it to the prop value `secondary`.
- `src/styles.css`: Tailwind and readable aliases such as `bg-accent` and `text-ink` for the exported tokens. The font is Inter from `@fontsource-variable/inter`.

The frame in Figma is 1040 px wide. How the page behaves on narrower screens was decided in code; there was no mobile frame.

## Check

```sh
npm test
npm run build
```

The test renders the components on the server and checks the variants, HTML escaping, a changed text and the semantic elements. It does not compare the page with the design: for that, open it next to the `preview.png` of a handoff.

## Use it in another project

Copy `DesignPreview.jsx`, the tokens you need and their theme aliases into a project with Tailwind v4, and merge the CSS imports into its stylesheet. In the Next.js App Router, import the global stylesheet in `app/layout.jsx` and use the project's own font setup.

`DesignPreview` needs no client component. A parent that uses state or event handlers does. `main.jsx` is the entry of this Vite example, so leave it out.

When the design changes, export a new handoff into a new folder and apply the differences to the code. Nothing flows back from the code to Figma.
