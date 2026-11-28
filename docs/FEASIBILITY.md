# Linux Savanna Browser – etap 1: iCloud Bookmark Bridge (analiza wykonalności)

Data: 2026-11-23. Stan: analiza, nic nie zostało zaimplementowane ani zalogowane na koncie.

## 1. Jak Safari synchronizuje zakładki

- Apple nie ma publicznego API do zakładek. Na Macu synchronizacją zajmuje się `SafariBookmarksSyncAgent` (CloudKit).
- Według projektu `euank/icloud-safari-rs` (Rust, Apache-2.0/MIT, 7 commitów, ostatni 2026-10-17, eksperymentalny):
  - kontener **`com.apple.SafariShared.WBSCloudBookmarksStore`**, baza **private**, strefa **`Bookmarks`**
    (karty: `com.apple.SafariShared.CloudTabs` / `CloudTabs`, historia: `com.apple.SafariShared.History` / `History`);
  - endpoint `gateway.icloud.com/ckdatabase/api/client/record/sync` (protobuf), nagłówek `x-cloudkit-bundleid: com.apple.Safari`;
  - rekord zakładki ma pola: id, rodzaj (folder/zakładka), rodzic, tytuł, URL, data dodania, pozycja (kolejność);
    typ rekordu prawdopodobnie `BookmarkLeaf` (niepotwierdzone).
- **Szyfrowanie – kluczowy problem.** Pola rekordów są zaszyfrowane PCS (klucze ochrony rekordów CloudKit).
  README tego projektu mówi wprost, że samo zalogowanie nie wystarcza do odszyfrowania danych Safari. Trzeba
  dołączyć się do kręgu zaufania (Octagon) kodem blokady urządzenia Apple – u autora to jeszcze nie działa
  w pełni (HTTP 409).
- Tabela Apple ([iCloud data security overview](https://support.apple.com/102651)): przy **standardowej ochronie**
  zakładki Safari są szyfrowane „w transporcie i na serwerze” (klucze ma Apple), a historia, grupy kart i karty
  iCloud – end-to-end. Przy **Zaawansowanej ochronie danych (ADP)** zakładki też są E2E.
  Nie wiadomo, czy przy standardowej ochronie serwer odda zakładki odszyfrowane klientowi spoza Apple –
  to jedyna rzecz, którą rozstrzygnie dopiero próba na prawdziwym koncie.
- `pyicloud` (2026.10.1, którego używamy w Photos) ma ogólnego klienta CloudKit (`pyicloud.common.cloudkit`)
  i usługi Notes/Reminders zbudowane na nim, ale nie obsługuje Safari. Jego sesja jest sesją **icloud.com (web)**.
  icloud.com nie ma aplikacji zakładek, więc token webowy najpewniej **nie dostanie dostępu** do kontenera Safari.
  icloud-safari-rs loguje się więc jak urządzenie (GrandSlam SRP + 2FA + anisette). Na Linuksie anisette wymaga
  pobrania APK Apple Music (ok. 136 MiB) i uruchomienia z niego bibliotek Apple `libCoreADI.so`.

## 2. Logowanie w naszych aplikacjach

| Aplikacja | Sposób | Do zakładek? |
|---|---|---|
| linux-icloud-mail | IMAP + hasło do aplikacji, libsecret (`config.py`) | Nie – IMAP nie daje CloudKit |
| linux-icloud-calendar | CalDAV/CardDAV + hasło do aplikacji | Nie |
| linux-icloud-photos | `pyicloud` (SRP + 2FA, zaufana sesja w `~/.config/.../session`, hasło w `keyring`) | Częściowo: można przenieść logowanie, 2FA, zapis sesji i wzorzec `bridge.py`; kontener Safari prawdopodobnie niedostępny z sesji webowej |

Do ponownego użycia: `ICloud.login` / `verify_2fa` / `trust_session` z `linux-icloud-photos/src/backend.py`,
przechowywanie hasła (libsecret z Mail), heurystyki błędów logowania (`AUTH_TEXT_HINTS`).

## 3. Co realnie działa

| Scenariusz | Ocena |
|---|---|
| Odczyt zakładek z iCloud przez sesję pyicloud (web) | **Niepewne, raczej nie** – do sprawdzenia jednym zapytaniem `ckAppInit`/`records/query` |
| Odczyt przez logowanie „jak urządzenie” (GrandSlam + anisette) | Technicznie możliwe, ale ciężkie: binaria Apple z APK, kruche, ryzyko ToS |
| Odszyfrowanie pól przy włączonym ADP | **Nie** bez Octagon (kod urządzenia; u autora nie działa end-to-end) |
| Zapis dwukierunkowy | **Nierealny na v1**: szyfrowanie PCS przy zapisie, konflikty pozycji, ryzyko uszkodzenia zakładek na wszystkich urządzeniach |
| Import jednorazowy z pliku HTML eksportowanego z Safari (Mac: Plik → Eksportuj zakładki; iOS 18+: Ustawienia → Aplikacje → Safari → Eksportuj) | **Pewne**, zero ryzyka dla konta |
| Import z Chrome/Brave/Firefox (lokalne pliki profilu) | **Pewne** |

## 4. Ryzyka

1. **Nieoficjalny protokół** – Apple może go zmienić w każdej chwili (pyicloud łatamy już teraz w Photos).
2. **Blokada konta / alerty bezpieczeństwa** – logowanie jako „urządzenie” z fałszywym anisette i wiele prób 2FA
   może zablokować Apple ID; próby odzyskiwania Octagon są limitowane („nie zgaduj kodów”).
3. **Apple ToS / licencje** – pobieranie i uruchamianie bibliotek z APK Apple Music w aplikacji z naszej serii
   to ryzyko prawne i reputacyjne; tego nie powinniśmy dystrybuować w `.deb`.
4. **Uszkodzenie danych przy zapisie** – błąd w zapisie trafi na iPhone'a i Maca.
5. **Prywatność** – klucze PCS/sesje to bardzo wrażliwe dane; musiałyby być tylko w libsecret.

## 5. Silnik przeglądarki – rekomendacja: **Chromium przez Electron z Widevine (castLabs ECS)**

Wymagania od użytkownika (2026-11-23): **DRM musi działać** oraz **bezpieczeństwo/prywatność jak w Brave**.
To wyklucza WebKitGTK (na Linuksie nie ma Widevine).

| | Electron (castLabs ECS) | WebKitGTK 6.0 | QtWebEngine | Własny build Chromium/fork Brave |
|---|---|---|---|---|
| Widevine (Netflix, Spotify, Apple Music web) | **Tak** – już działa w `linux-apple-music-player` (`components.whenReady()`) | Nie | Częściowo (systemowa wtyczka) | Tak |
| Silnik i izolacja | Chromium: sandbox, site isolation, procesy per karta | WebKit | Chromium | Chromium |
| Blokowanie reklam/trackerów | `@ghostery/adblocker-electron` (listy EasyList/EasyPrivacy/uBlock) albo `adblock-rust` Brave przez N-API | content filters | interceptor | Brave Shields |
| Pasuje do serii | Tak – mamy już 2 appki Electron (WhazzApp, Apple Music) | Tak | Nie | Nie (build: godziny, ~100 GB) |
| Łatki bezpieczeństwa | Electron opóźnia się kilka dni/tygodni za Chrome – trzeba wydawać na bieżąco | Ubuntu | Qt | my |

Co z „bezpieczeństwa jak w Brave” da się zrobić w Electronie:
- **Tak:** blokowanie reklam i trackerów (te same listy co Brave), blokada ciasteczek stron trzecich,
  HTTPS-only z ostrzeżeniem, usuwanie parametrów śledzących z URL (`utm_*`, `fbclid`…), osobna sesja
  dla okna prywatnego (w pamięci), sandbox + `contextIsolation`, brak Node w stronach, blokada uprawnień
  (kamera, lokalizacja) z pytaniem, Global Privacy Control, DoH (Cloudflare/Quad9) w ustawieniach.
- **Częściowo:** ochrona przed fingerprintingiem – Brave robi to łatkami w C++ („farbling”); w Electronie
  tylko wstrzykiwany skrypt (canvas/WebGL/audio szum) – słabsze, do wykrycia.
- **Nie:** okna Tor, Brave Rewards, Web Store Chrome (Electron ładuje tylko część rozszerzeń MV3).
- DRM na Linuksie to Widevine L3 – jak w Chrome na Linuksie (np. Netflix ok. 720p).

## 6. Wniosek

- Zakładki z iCloud **tylko do odczytu** – *może* da się zrobić, ale wynik zależy od jednego testu, którego
  nie da się zrobić bez prawdziwego konta: czy sesja pyicloud dostaje dostęp do kontenera Safari i czy pola są
  czytelne (przy standardowej ochronie) czy zaszyfrowane.
- **Dwukierunkowa synchronizacja – nie** na tym etapie (ryzyko dla danych i konta, protokół szyfrowania niedopracowany
  nawet w jedynym istniejącym projekcie).
- Silnik zmieniony na Chromium/Electron (DRM wymagany) – patrz sekcja 5.
- Plan B, który na pewno zadziała: import zakładek z pliku HTML Safari oraz z Chrome/Brave/Firefox.

## 7. Proponowany prototyp (czeka na decyzję – NIE napisany)

**P1 – „silnik” (najpierw, bez konta Apple):** okno Electron z castLabs ECS (ta sama baza co Apple Music Player).
- Minimalny UI w stylu Safari: jeden pasek (wstecz/dalej, pole adresu z wyszukiwaniem, tarcza, karty),
  Aurora jasny/ciemny, własny pasek tytułu.
- Karty jako `WebContentsView`, każda z `sandbox: true`, `contextIsolation`, bez Node.
- Tarcza: `@ghostery/adblocker-electron` z EasyList + EasyPrivacy, licznik zablokowanych na stronie,
  wyłączanie per witryna; blokada ciasteczek stron trzecich; HTTPS-only; czyszczenie parametrów śledzących.
- Okno prywatne (sesja w pamięci).
- Kryteria „działa”: odtwarza testy DRM (Shaka Player / Bitmovin Widevine demo), tarcza blokuje na
  stronach testowych (np. d3ward toolkit, EFF Cover Your Tracks), `.deb` i zużycie RAM w rozsądnych granicach.

**P2 – zakładki (bez konta):** import z pliku HTML eksportu Safari oraz z profili Chrome/Brave/Firefox,
lokalny pasek i menedżer zakładek.

**P3 – opcjonalnie, tylko za zgodą i przy próbie na koncie:** `savanna-bookmark-probe` (CLI, tylko odczyt)
– jedna próba logowania przez pyicloud, sprawdzenie dostępu do kontenera Safari i czy pola są czytelne.
Bez anisette i bez binariów Apple. Jeśli się nie uda – zostaje P2.

## Źródła

- https://github.com/euank/icloud-safari-rs (kontenery, strefy, szyfrowanie PCS, Octagon)
- https://support.apple.com/102651 (kategorie szyfrowania iCloud)
- https://macosbin.com/bin/safaribookmarkssyncagent
- https://labs.detectify.com/writeups/hacking-cloudkit-how-i-accidentally-deleted-your-apple-shortcuts/ (struktura CloudKit)
- Lokalnie: `linux-icloud-photos/src/backend.py`, `ARCHITECTURE.md`; pyicloud 2026.10.1 w `/opt/linux-icloud-photos/venv`
