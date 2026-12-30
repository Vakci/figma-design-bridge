# Design Bridge

Lokalni Figma plugin za zajednički rad sa coding agentom. Agent čita dokument i šalje JSON komande; plugin pravi i menja prave Figma elemente, komponente, stilove i varijable. Dizajn ostaje potpuno izmenjiv u Figmi.

Node.js 22+ i Figma desktop za Windows. Sam plugin i bridge nemaju npm pakete, build korak, Figma API token ili zaseban OpenAI API ključ. Razgovor i generisanje komandi obavlja agent koji već koristiš. Izdvojeni React primer ima sopstvene frontend zavisnosti.

## Pokretanje

1. U ovom folderu jednom pokreni `npm link`, zatim `design-bridge start` i ostavi proces uključen. Prvo pokretanje pravi ključ za povezivanje.
2. U Figma desktop aplikaciji otvori dokument sa pravom izmene. Izaberi **Plugins → Development → Import plugin from manifest…**, otvori ovaj folder i izaberi **manifest.json**. Uvoz radiš samo jednom.
3. Pokreni **Design Bridge**. Nalazi se među razvojnim pluginima; u novijem interfejsu dostupan je i u **Tools**.
4. Plugin se povezuje sam, bez unošenja ključa, i sam se vraća posle ponovnog pokretanja servisa. Ako prijavi da ključ nedostaje ili je promenjen, pokreni servis pa ponovo pokreni plugin.
5. Ostavi plugin otvoren dok radimo. Na kraju klikni **Disconnect**, a servis zaustavi sa Ctrl+C.

```powershell
design-bridge start
```

U drugom terminalu, ili kroz agentove alate:

```powershell
design-bridge status
design-bridge document
design-bridge selection --target ab12cd
design-bridge run examples/starter.json --target ab12cd
design-bridge export 5:20 output/preview.png --target ab12cd
```

`ab12cd` zameni oznakom `target` iz odgovora na `status`. Oznaka pripada trenutno povezanom dokumentu; komanda bez nje ili sa oznakom drugog dokumenta (`TARGET_CHANGED`) se ne izvršava. `design-bridge status --wait` čeka da se plugin poveže. ID `5:20` u poslednjem primeru zameni stvarnim ID-jem iz rezultata. `npm run demo -- --target ab12cd` izvršava isti starter primer. Svako novo pokretanje primera pravi novi ekran i komponente; stilovi i varijable se ažuriraju po imenu.

## U sledećem projektu

Plugin ne mora ponovo da se pravi ili uvozi. Otvori drugi Figma dokument, pokreni Design Bridge i povezaće se sa istim lokalnim servisom. Dok je prethodni dokument povezan, novi panel čeka; klikni **Use this document** da preuzme vezu.

Posle `npm link` u ovom folderu, agent može koristiti komandu `design-bridge` iz bilo kog projekta:

```powershell
design-bridge status
design-bridge run dizajn.json --target ab12cd
```

Primer poruke za novi razgovor:

> Koristi Design Bridge. Proveri status i otvoreni dokument, pa napravi dizajn prema ovom briefu: …

### Skill za bržu pripremu komandi

Skill [design-bridge](skill/SKILL.md) nalazi se u folderu `skill/` i namenjen je radu iz bilo kog projekta. Sadrži postupak ciljanog čitanja i ponovne upotrebe komponenti, kratke recepte i dve Node pomoćne funkcije za nove frame-ove i tekst. Slanje i dalje ide kroz ovaj CLI. Nema dodatnih zavisnosti ni MCP servera.

## Besplatni Figma nalog

Starter primer koristi lokalne komponente, stilove, varijable i jedan podrazumevani režim kolekcije. Ne koristi deljene biblioteke, Dev Mode ili dodatne režime. Plugin poštuje ograničenja Figma naloga; nema zaobilaženja ograničenja plana. Učitavanje lokalnog razvojnog plugina zahteva desktop aplikaciju.

Izvori: [Figma Plugin Quickstart](https://developers.figma.com/docs/plugins/plugin-quickstart-guide/), [varijable](https://help.figma.com/hc/en-us/articles/15339657135383-Guide-to-variables-in-Figma), [ograničenja režima u API-ju](https://developers.figma.com/docs/plugins/api/VariableCollection/).

## Prenos dizajna u kod

```powershell
design-bridge handoff 5:20 output/moj-dizajn-v1 --target ab12cd
```

Komanda čita ceo izabrani frame, stvarne instance i njihove master komponente/varijante, stilove, varijable, tekstualne raspone i CSS koji vraća Figma. Zatim pravi paket sa `design.json`, referentnim `preview.png`, `tokens.css`, `tokens.tailwind.css`, mapom tokena i uputstvom. Folder mora biti nov; izvoz neće prepisati ranije izvezen ili ručno izmenjen kod. Ova operacija ne menja dizajn u Figmi i ne zahteva Dev Mode.

Paket je zajednički izvor iz kog agent piše **React, Next.js, HTML/CSS**, uz **Tailwind ili običan CSS**, prema konvencijama ciljnog projekta. Komanda `handoff` sama ne generiše aplikaciju: semantiku, responzivnost i ponašanje agent implementira i proverava. Vektori se dodatno izvoze komandom `export`, a originale slika dodaje `handoff --assets`; font fajlovi nisu uključeni u paket. Brojčani tokeni ostaju bez jedinice, a CSS dužine koriste `calc(var(--token) * 1px)`.

Tokene je moguće koristiti nezavisno od frameworka. Tailwind fajl definiše color utilities za Tailwind v4; izvoz čuva alias veze i selektore režima. CSS nazivi imaju stabilan sufiks izveden iz Figma ID-ja radi izbegavanja kolizija, a `token-map.json` ih povezuje sa originalnim imenima.

Za narednu iteraciju izvezi `moj-dizajn-v2`; agent poredi promene i primenjuje ih u postojećem kodu. Izmene koda se ne sinhronizuju automatski nazad u Figmu.

### React + Tailwind primer

U `examples/react-tailwind` je implementacija probnog ekrana sa ponovo upotrebljivim `Button` i `DesignPreview` komponentama, pravim izvezenim tokenima, lokalnim Inter fontom i responzivnim rasporedom. Panel ispod prikaza omogućava promenu varijante, teksta i boje, uz vraćanje početnih vrednosti. Promene tog panela važe samo u browser prikazu.

```powershell
cd examples/react-tailwind
npm ci
npm run dev
```

Otvori `http://127.0.0.1:5173`. `npm test` proverava React komponente, a `npm run build` pravi statički build. Detalji integracije, uključujući Next.js, su u `examples/react-tailwind/README.md`.

## JSON komande

`design-bridge run file.json --target ab12cd` prima jednu komandu ili `batch` od 1–200 komandi. `ref` daje objektu ime koje ostale komande iste grupe koriste kao `$ime`. Izlazni `refs` sadrži stvarne Figma ID-jeve koje treba koristiti u narednim pozivima. Reference važe samo unutar jedne grupe i samo u poljima za ID; tekst koji počinje sa `$` ostaje tekst.

```json
{
  "op": "batch",
  "commands": [
    {
      "op": "node.create",
      "kind": "FRAME",
      "ref": "card",
      "props": {
        "name": "Profile card",
        "width": 360,
        "height": 160,
        "layoutMode": "VERTICAL",
        "primaryAxisSizingMode": "AUTO",
        "paddingTop": 24,
        "paddingBottom": 24,
        "paddingLeft": 24,
        "paddingRight": 24,
        "itemSpacing": 12,
        "cornerRadius": 16,
        "fills": [{"type": "SOLID", "color": "#F4F2EC"}]
      },
      "children": [
        {
          "kind": "TEXT",
          "ref": "title",
          "props": {
            "name": "Title",
            "fontName": {"family": "Inter", "style": "Medium"},
            "fontSize": 24,
            "characters": "Zdravo, Figma!",
            "textAutoResize": "WIDTH_AND_HEIGHT"
          }
        }
      ]
    },
    {"op": "selection.set", "nodeIds": ["$card"]}
  ]
}
```

| Operacija | Polja / rezultat |
| --- | --- |
| `context` | Ime dokumenta, stranica i izabrani elementi; koristi je `status`. |
| `document` | Dokument, stranice, trenutna selekcija i prvih 200 korenskih elemenata aktivne stranice. |
| `selection` | Izabrani elementi sa decom do dubine 2. |
| `get` | `nodeId`, opcioni `depth` 0–5; najviše 500 potomaka. `truncated` označava nepotpun prikaz. |
| `handoff` | `nodeId`, opcioni `maxNodes` 1–2000 (500). Ceo frame i povezani izvori komponenti; izvoz prijavljuje grešku ako premaši limit, umesto odsečenog dizajna. |
| `styles`, `variables`, `fonts` | Lokalni stilovi, kolekcije/vrednosti varijabli ili dostupni fontovi. |
| `node.create` | `kind`, `props`, opcioni `parentId`, `ref`, `children`. Vrste: FRAME, RECTANGLE, ELLIPSE, TEXT, COMPONENT, LINE, VECTOR, SECTION. |
| `image.create` | `file`: putanja do PNG/JPEG/GIF slike od najviše 5.000.000 bajtova, relativna u odnosu na komandni fajl; opcioni `scaleMode`, `props`, `parentId`, `ref`. Pravi pravougaonik sa izmenjivom IMAGE ispunom; dimenzije zadaj kroz `props`. CLI pre slanja menja `file` base64 poljem `data`, a isto važi i za IMAGE ispune. |
| `image.get` | `nodeId`, opcioni `index` ispune; vraća `hash` i original slike kao base64 `data`. CLI: `design-bridge image <id> <fajl>`. |
| `node.update` | `nodeId`, `props`, opcioni `parentId` za premeštanje i `index` za redosled unutar tog roditelja. |
| `node.clone` | `nodeId`, opcioni `props`, `parentId`, `ref`. |
| `node.delete` | `nodeId`, eksplicitno `confirm: true`. Ne briše stranice/dokument. |
| `component.instance` | `componentId`, opcioni `parentId`, `props`, `ref`, `componentProperties`. |
| `component.fromNode` | `nodeId`, opcioni `ref`. Pretvara postojeći element u komponentu uz očuvane osobine i decu. |
| `component.variants` | `componentIds` sa najmanje dve komponente, opcioni `parentId`, `props`, `ref`. Imena komponenti npr. `State=Default` i `State=Hover`. |
| `component.property` | `nodeId`, `name`, `type`, `defaultValue`; vraća stvarni ključ nove component property. |
| `instance.properties` | `nodeId`, `properties` sa stvarnim ključevima svojstava instance. |
| `style.upsert` | `kind`: PAINT/TEXT/EFFECT/GRID, `name`, `props`, opcioni `ref`. Postojeći lokalni stil istog imena ažurira se bez dupliranja. |
| `collection.upsert` | `name`, opcioni `modeName`, `ref`. Koristi postojeći podrazumevani režim. |
| `variable.upsert` | `collectionId`, `name`, `type`: COLOR/FLOAT/STRING/BOOLEAN, `value`, opcioni `modeId`, `scopes`, `ref`. Alias: `"value":{"alias":"$drugaVarijabla"}`. |
| `variable.bind` | `nodeId`, `field`, `variableId`. Za boje: `field: "fills"` ili `"strokes"`, opcioni `index` (0). Za druge vrednosti koristi Figma variable binding field. `variableId: null` uklanja vezu. |
| `page.create` | `name`, opcioni `ref`; pravi i aktivira stranicu, u okviru ograničenja plana. |
| `page.set` | `nodeId` stranice. |
| `selection.set` | `nodeIds`, opcioni `zoom: false`. |
| `node.group` | `nodeIds` (1+), opcioni `parentId` (podrazumevano roditelj prvog), `index`, `props`, `ref`. Pravi GROUP od postojećih elemenata. |
| `node.ungroup` | `nodeId` grupe, frame-a ili boolean operacije; vraća oslobođenu decu. Frame gubi Auto Layout. |
| `node.boolean` | `operation`: UNION/SUBTRACT/INTERSECT/EXCLUDE, `nodeIds` (2+), opcioni `parentId`, `index`, `props`, `ref`. Rezultat dobija Figma podrazumevanu sivu ispunu; zadaj `props.fills`. |
| `node.flatten` | `nodeIds` (1+), opcioni `parentId`, `index`, `props`, `ref`. Spaja u jedan VECTOR. |
| `text.range` | `nodeId` TEXT elementa, `ranges`: niz `{start, end, ...}` sa `fontName`, `fontSize`, `fills`, `textStyleId`, `fillStyleId`, `lineHeight`, `letterSpacing`, `textCase`, `textDecoration`, `hyperlink`. Stilizuje deo teksta; `get` na mešovitom tekstu vraća `textSegments`. |
| `svg.create` | `svg` ili `file` (putanja do SVG fajla), opcioni `parentId`, `props`, `ref`. |
| `export` | `nodeId`, `format`: PNG/JPG/SVG/PDF; za PNG i JPG opcioni `scale` 0.1–4 ili `max` (duža strana u pikselima, samo smanjuje). Vraća base64 `data`; CLI komande `export` i `preview` upisuju fajl. |

`props` koristi Figma Plugin API nazive. Podržani su položaj i dimenzije, ispune, potezi (uključujući pojedinačne strane), efekti, uglovi, maske (`isMask`, `maskType`), Auto Layout, constraints, tekst, tipografija, `textTruncation`/`maxLines`, `hyperlink` i povezivanje stilova. Tačna lista je `NODE_PROPS` u `plugin/code.js`; nepodržana polja se odbijaju. Fontovi se učitavaju pre izmene teksta. `fills`/`strokes`/`paints` prihvataju standardne Figma paint objekte, uz pogodnost heksadecimalnih boja `#RRGGBB`/`#RRGGBBAA` za SOLID paint. COLOR varijable takođe prihvataju heksadecimalne boje.

Za svojstva cele komponente napravi property komandom `component.property`, pa njegov vraćeni ključ poveži sa detetom preko `props.componentPropertyReferences` (npr. `{"visible":"Checked#…"}` ili `{"characters":"Name#…"}`). Postojeća svojstva u toj mapi treba sačuvati kada dodaješ novo. `props.isExposedInstance: true` na ugnježdenoj instanci u master komponenti prikazuje njena svojstva u panelu roditeljske instance. Figma proverava dozvoljene tipove i opseg tih veza.

## Greške i oporavak

- Jedna grupa pravi granicu za Figma Undo. Grupa nije atomska transakcija: ako jedna operacija padne, prethodne ostaju primenjene. Rezultat navodi `failedIndex`, `completed`, `refs` i `mayHaveChanges`. Neispravan novokreirani element se uklanja; izmene postojećeg elementa mogu biti delimične.
- Nakon greške prvo pročitaj dokument. Ne ponavljaj celu grupu automatski. Vrati je kroz Figma Undo ili popravi samo neuspeli deo.
- Čitanje problematične komponente vraća dostupne podatke i `warnings`, tako da se konflikt može popraviti. Za prebacivanje varijante menjaj `Style` na instanci; promena vrednosti na glavnoj komponenti menja definiciju i može napraviti duplikat.
- Ako odgovor kasni preko 60 sekundi nakon preuzimanja komande, ishod je nepoznat. Servis blokira nove komande do prijema rezultata ili novog povezivanja, posle kog je ishod `unknown`. Koristi `design-bridge result <request-id>` i sačekaj. Rezultati poslednjih 50 komandi postoje samo u memoriji servisa.
- Ako je plugin zatvoren tokom izvršavanja, rezultat može biti izgubljen. Proveri dokument pre ponovnog pokretanja servisa i bilo kakvog ponavljanja. Restart ne poništava izmene u Figmi.
- Ako `design-bridge start` javi da port 3847 drži drugi program ili druga verzija, zaustavi taj proces. Ako servis već radi, komanda to javi i ne pokreće drugi.
- Promene `plugin/code.js` i `plugin/ui.html` zahtevaju ponovno pokretanje plugina (ili Figma hot reload). Pre izmena koda prekini vezu kada nema aktivne komande.

## Opseg prve verzije

Jedan aktivan dokument, sekvencijalne grupe, maksimalno 500 novih elemenata po komandi. HTTP tela su ograničena na 8 MiB, a izvoz na 1.5 MB pre JSON kodiranja. Nema proizvoljnog izvršavanja JavaScripta, cloud servisa, automatskog objavljivanja biblioteke ili naprednih prototip interakcija.

Servis sluša samo na `127.0.0.1:3847` i, gde postoji IPv6 loopback, na `[::1]:3847`; ne pokreće se ako tu adresu drži drugi program. Figma panel mu pristupa preko `localhost:3847`, dozvoljenog u manifestu. Svaki zahtev zahteva nasumičan lokalni ključ, uz proveru Host i Origin zaglavlja. Ključ je trajan i stoji u fajlovima `.bridge/session.json` i `.bridge/key.html`, izuzetim iz Gita; nemoj ih deliti ili kopirati u dokument. `design-bridge rotate` ga menja; pokreni je jednom posle prelaska sa verzije 0.2.0, koja je ključ ispisivala u terminalu. Figma i sam agent i dalje imaju sopstveni uobičajeni način obrade podataka.

## Provera

```powershell
npm test
```

Testovi koriste Node standardnu biblioteku: autentifikacija, Host/Origin zaštita, povezivanje samo jednog dokumenta, dostava bez dupliranja, oporavak zakasnelih odgovora, validacija operacija, čišćenje neispravnih kreiranja i inicijalizacija panela u ograničenom iframe okruženju. To nisu zamena za test u Figmi. Starter primer je napravljen i ponovo pročitan u Figma desktop aplikaciji na korisnikovom besplatnom nalogu; PNG pregled je u `output/starter-preview.png`.
