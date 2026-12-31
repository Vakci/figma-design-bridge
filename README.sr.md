# Design Bridge

[English](README.md)

Design Bridge omogućava tvom coding agentu (Claude Code, Codex ili bilo koji drugi koji ume da pokreće komande) da čita i menja dokument koji ti je otvoren u Figmi. Plugin u Figmi, mali servis na tvom računaru i komanda `design-bridge` prenose njegova uputstva, a u dokumentu nastaju pravi Figma slojevi, komponente, Auto Layout, stilovi i varijable, pa sve i dalje možeš da doteruješ ručno. Ne treba ti Figma API token, plaćen Figma nalog ni npm paketi, a sa računara ne odlazi ništa osim onoga što agent šalje svom modelu.

## Šta ti treba

- Figma desktop aplikacija i besplatan Figma nalog. Lokalni plugin ne može da se učita u browseru.
- [Node.js](https://nodejs.org) 22 ili noviji i Git.
- Coding agent koji može da pokreće komande u terminalu. Komande možeš i da kucaš sam.

Uz pravu Figmu je do sada korišćen samo na Windowsu.

## Instalacija

**1. Preuzmi kod.** Kloniraj ga negde unutar svog korisničkog foldera i ostavi ga tu: Figma odatle učitava plugin, a u njemu stoji i ključ za povezivanje.

```sh
git clone https://github.com/Vakci/figma-design-bridge.git
cd figma-design-bridge
npm link
```

Posle `npm link` komanda `design-bridge` radi iz svakog foldera. Ako ti sistem to ne dozvoli, umesto `design-bridge` piši `node <putanja do klona>/cli.mjs`.

**2. Pokreni servis** u zasebnom terminalu i ostavi taj terminal otvoren dok radiš. Uradi to pre sledećeg koraka: prvo pokretanje pravi fajl sa ključem, a bez njega Figma neće da pokrene plugin.

```sh
design-bridge start
```

**3. Uvezi i pokreni plugin.** U Figma desktop aplikaciji otvori nov dizajn fajl, izaberi **Plugins → Development → Import plugin from manifest…** i u klonu izaberi `manifest.json`. Zatim pokreni **Plugins → Development → Design Bridge**. Na panelu će pisati **Connected**; ništa ne moraš da nalepiš. Ostavi panel otvoren dok radiš.

Uvoz radiš samo jednom. Ubuduće je najlakše da agentu, kad dobije [skill](#prva-komanda), kažeš da pokrene Design Bridge. On pokreće servis u pozadini, a ti pokreneš plugin u fajlu u kom želiš da radiš. Drugi način je `design-bridge start` u terminalu.

Servis se sam gasi 3 minuta pošto zatvoriš panel, ili posle 10 minuta ako se nijedan panel nije povezao, pa ništa ne ostaje da radi bez potrebe. Održava ga samo komanda na koju Figma još nije odgovorila.

## Prva komanda

U drugom terminalu, u folderu klona:

```sh
design-bridge status
```

```text
{"connected":true,"target":"ab12cd","document":"Untitled","page":{"id":"0:1","name":"Page 1"},"selection":[]}
```

`target` je oznaka ovog dokumenta i ovog pokretanja plugina. Nosi je svaka komanda koja čita ili menja dokument, da ništa ne završi u pogrešnom fajlu. Umesto `ab12cd` stavi svoju oznaku i napravi probni ekran u novom fajlu:

```sh
design-bridge run examples/starter.json --target ab12cd
```

U Figmi se pojavljuje ekran sa dugmetom u dve varijante, stilovima teksta i varijablama za boje. Odgovor pod `refs` navodi ID svega što je napravljeno. Onaj koji se zove `screen` stavi umesto `5:20` i sačuvaj sliku ekrana:

```sh
design-bridge preview 5:20 look.png --target ab12cd
```

Jedan Undo u Figmi vraća ceo ekran. Dalje prepusti posao agentu: `design-bridge install-skill --claude` ili `design-bridge install-skill --codex` povezuje skill iz kog agent uči komande.

Bezbednost, ograničenja, rešavanje problema i spisak svih operacija su u [engleskom README-u](README.md#security).
