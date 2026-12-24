# Savanna: plan kolejnych wersji

Stan: 2026-12-24 (wydana wersja 0.9.5, już bez dopisku „beta”; 0.6.0-beta to pierwsze publiczne wydanie).
Wzorem jest układ, zachowanie i funkcje Safari. Nazwa, ikona i grafiki są własne (bez logo i znaków Apple).

## Zrobione
- **0.1.0–0.1.1**: silnik Chromium z Widevine, tarcza (Ghostery), tryb tylko HTTPS, GPC, blokada ciasteczek stron
  trzecich, okna prywatne, zakładki z importem (Safari HTML, Brave, Chrome, Firefox…), ciemna ikona w docku, poprawione zamykanie kart.
- **0.1.2**: wszystkie menu w stylu Aurora (jasne/ciemne), aktualizacje z poziomu przeglądarki (Ustawienia → Aktualizacje).

## 0.2.x – tryb ciemny stron i hasła (zrobione)
- **Tryb ciemny stron** (Dark Reader): ciemne tło dla stron bez własnego ciemnego motywu. Strony z własnym ciemnym motywem
  zostają bez zmian. Tryby „Jak system / Zawsze / Wyłączony” w Ustawieniach, wyjątki dla stron w menu ⋯.
- **Sejf haseł** zaszyfrowany kluczem z pęku kluczy GNOME.
- **Import haseł**: bezpośrednio z Brave, Chrome, Chromium (Edge, Vivaldi); z CSV (Firefox, aplikacja Hasła na Macu, Chrome, Bitwarden…).
- **Autouzupełnianie**: lista kont pod polem logowania, uzupełnienie po kliknięciu.
- **„Zapisać hasło?”** po zalogowaniu (Zapisz / Nie teraz / Nigdy dla tej strony), także aktualizacja zmienionego hasła.
- **Strona haseł** (⋯ → Hasła): wyszukiwanie, pokaż/kopiuj (po haśle systemowym), edycja, usuwanie, eksport do CSV.

## 0.3.0 – iPhone, droga A (zrobione)
- Import pliku „Safari Export….zip” z iPhone'a (iOS 18.2+): zakładki, hasła, historia; karty płatnicze pomijane;
  przycisk „Przenieś plik ZIP do kosza” (plik zawiera hasła jawnym tekstem).
- Eksport z Savanny do pliku ZIP w formacie Safari (zakładki, hasła) do importu na iPhonie.
- Autouzupełnianie działa też w formularzach w rozwijanych panelach (fora itp.).

## 0.3.1 – iCloud Drive (zrobione)
- Logowanie Apple ID + 2FA (biblioteka z Linux iCloud Photos, hasło nie jest zapisywane), wykrywanie nowych plików
  „Safari Export” w iCloud Drive → Pobrane co 30 min z powiadomieniem, import jednym kliknięciem i przeniesienie pliku
  do „Ostatnio usuniętych”; eksport Savanny prosto do iCloud Drive.

## 0.4.0 – hasła w pęku kluczy i profil Savanny (zrobione)
- Każde hasło to osobny wpis w pęku kluczy GNOME (Seahorse: „Savanna: strona (użytkownik)”); automatyczne przeniesienie z 0.2/0.3.
- Zaszyfrowany profil (zakładki, hasła, historia, ustawienia) z własnym hasłem profilu: kopia lokalna + iCloud Drive → Savanna,
  automatycznie raz na dobę; przywracanie z iCloud albo z pliku (pusta Savanna = odtworzenie 1:1, inaczej scalenie).

## 0.4.1–0.6.0-beta (zrobione)
- Podmenu z opóźnieniem i obok menu; krótsze „Zakładki”.
- Logowanie dwuetapowe (Google, Apple, Microsoft): podpowiedź przy samym e-mailu, hasło wpisuje się na następnym ekranie.
- **Logowanie do Google działa** (oryginalny identyfikator Electrona na stronach Google/YouTube).
- **YouTube działa** (naprawione wielokrotne wstrzykiwanie skryptów Ghostery).
- **Karty płatnicze**: numer w pęku kluczy, bez CVV, uzupełnianie po haśle systemowym; w kopii profilu.
- 0.5.3: odświeżanie po lewej, filmy w kartach otwartych w tle czekają, aż na nie przejdziesz; naprawiony błąd „reading 'stop'”.
- 0.5.4: podpowiedź wpisywana od razu w pasku adresu (np. „you” → youtube.com, Enter otwiera), węższe pole adresu (rozszerza się przy pisaniu).
- 0.5.5: jasna ikona bez białej otoczki (sama okrągła tarcza z kolorowym pierścieniem).
- 0.5.6: jasna ikona na brzoskwiniowym kafelku (wariant A), kształt jak w całej serii.
- 0.5.7: jeden pasek jak w Safari (karty obok pola adresu, które zwęża się przy kolejnych kartach; przyciski okna po prawej);
  grupy kart z własną nazwą (przycisk z lewej, menu karty → „Przenieś do grupy kart”, zapamiętywane w sesji); Historia (`savanna://history`, Ctrl+H).
- 0.5.8: po „+” albo Ctrl+T kursor od razu stoi w pasku adresu (strona nowej karty nie zabiera już fokusu).
- 0.5.9: poprawna data w „O programie” (build.sh wpisuje datę budowania).
- 0.5.10: menu prawego przycisku w pasku adresu (wytnij, kopiuj, wklej, wklej i przejdź, kopiuj adres strony); nowo otwarte Ustawienia i inne strony nie wstawiają kursora do paska adresu, więc „×” w pasku działa.
- 0.5.11: zamykanie kilku kart po kolei: karty nie przesuwają się pod kursorem, dopóki mysz jest nad paskiem kart (jak w Safari/Chrome), więc kolejne kliknięcie w „×” zamyka następną kartę, a nie otwiera pola adresu.
- 0.5.12: Enter w pasku adresu zawsze otwiera podpowiedź wpisaną w polu (np. „fac” → facebook.com), nawet gdy kursor myszy stoi nad listą podpowiedzi.
- 0.5.13: karta, której strona sama zniknęła (np. zamknęła się sama albo razem z kartą, która ją otworzyła), jest usuwana z paska zamiast powodować serię błędów „reading 'getURL'”.
- 0.5.14: „×” przy karcie nie aktywuje już pola adresu (po kliknięciu w stronę pole odzyskiwało fokus pod kursorem); tarcza nie blokuje zabezpieczeń antybotowych, antyfraudowych ani bramek płatności.
- 0.5.15: płatność w Allegro działa: strony nie widzą niedziałającego w Electronie `PaymentRequest`.
- 0.5.16: strony kasy i płatności nie są automatycznie przyciemniane; tryb ciemny wyłącza się sam, gdy tekst robi się nieczytelny.
- 0.5.17: karta otwarta przez stronę zostaje po zamknięciu karty, która ją otworzyła.
- 0.5.18: linki z innych aplikacji (WhazzApp, Google Chat, Viber…) otwierają się w Savannie (launcher usuwa odziedziczone `CHROME_DESKTOP`).
- 0.5.19–0.5.20: gdy GNOME nie pozwala oknu wyjść na wierzch, powiadomienie „Otwarto w Savannie” pokazuje okno po kliknięciu.
- 0.5.21: postęp pobierania na ikonie w docku (pasek z sumy bajtów + liczba pobrań), przez sygnał Unity LauncherEntry na stałym połączeniu D-Bus.
- 0.5.22: dymek Pobrane jak w Safari (Otwórz / Pokaż w folderze przy każdym pliku, pokazuje się sam po pobraniu), menu prawego przycisku na ikonie w docku z ostatnimi plikami, wybór folderu pobierania i „Pytaj, gdzie zapisać”, usuwanie/edycja zakładek prawym przyciskiem.
- 0.6.0-beta: pierwsze publiczne wydanie (repozytorium publiczne); aktualizacje w przeglądarce rozumieją wersje „-beta” (paczka .deb ma wersję `0.6.0~beta`, więc Debian ustawi ją przed `0.6.0`).
- 0.6.4-beta: strona Pobrane (`savanna://downloads`, Ctrl+J; lista zostaje po ponownym uruchomieniu), pasek z adresem linku pod kursorem
  (na dole okna), okienko przy ☆ (nazwa, folder, usuń), „Wycisz inne karty”, ukrywanie elementów strony (⋯ → „Ukryj elementy na stronie…”,
  zapamiętane dla strony), generator silnych haseł przy rejestracji, zalecenia bezpieczeństwa haseł (słabe, powtórzone, sprawdzanie wycieków
  na żądanie metodą k-anonimowości), kody jednorazowe 2FA (TOTP) przy koncie i w polach kodu, tarcza: polska lista filtrów, ukrywanie banerów
  ciasteczek, plakietka powiększenia w pasku adresu, ostrzeżenie przed stronami z list phishingu (CERT Polska, phishing-filter), „Wyślij na iPhone'a” (kod QR adresu strony).

- 0.6.5/0.6.6-beta: tłumacz jak w Safari/Chrome: „Przetłumacz zaznaczenie” w menu kontekstowym (okienko z Kopiuj / Zamień na stronie),
  tłumaczenie całej strony (ikona w pasku adresu, ⋯ → „Przetłumacz stronę…”, „Pokaż oryginał”), wykrywanie języka strony,
  „zawsze tłumacz ten język” / „nigdy na tej stronie”. Domyślnie lokalnie (Bergamot + modele Firefox Translations, pobierane
  na żądanie, sprawdzane SHA-256), opcjonalnie Google, DeepL (własny klucz w pęku kluczy) albo LibreTranslate.
  DNS: wbudowany resolver Chromium (jak w Chrome/Brave) i jedno ciche ponowienie przy ERR_NAME_NOT_RESOLVED.
- 0.6.7-beta: podgląd plików na Dysku Google w trybie ciemnym (przezroczyste ramki z jasnym tekstem nie dostają już białego tła),
  ostrzeżenie przed zamknięciem kilku kart („Nie ostrzegaj ponownie”, przełącznik w Ustawieniach), przeciąganie okna za wolne miejsce
  na belce i pasku zakładek (także z maksymalizacji), koniec błędu `[dock] bus: write after end` przy zamykaniu.
- 0.6.8-beta: tryb ciemny zostaje włączony na stronach z upartym białym oknem (np. zgody na Onecie): Savanna przyciemnia samo okno,
  a cały tryb ciemny wyłącza dopiero wtedy, gdy tekst nadal jest nieczytelny.
- 0.6.9-beta: ochrona przed fingerprintingiem i hasła działają też w ramkach wewnątrz stron (także pustych i w kartach otwartych przez stronę);
  ramki CAPTCHA, płatności i logowania Google/Apple/Microsoft bez szumu, karty płatnicze nigdy w ramkach. Znane braki: `window[0]`
  pustej ramki oraz lista haseł w ramce z tej samej witryny, po której okno strona sięga, zanim ramka się wczyta.

## 0.7.0–0.9.4 – pełna przeglądarka na co dzień (zrobione, wydane 23.12.2026)
- 0.7.0-beta, strony: pytania o kamerę, mikrofon, lokalizację i powiadomienia, panel strony przy adresie, wybór ekranu do udostępnienia,
  logowanie HTTP, pytanie przed opuszczeniem formularza, strona po awarii karty, sprawdzanie pisowni.
- 0.7.1-beta, karty: kolorowe grupy z nazwą, przypięte karty, przegląd kart z wyszukiwaniem (Ctrl+Shift+A), przenoszenie między oknami,
  zamykanie innych / po prawej, wczytywanie kart dopiero po wejściu, usypianie, przywracanie zamkniętej karty z historią.
- 0.7.2-beta, czytanie i media: Czytnik (F9), obraz w obrazie, lista „Na później” (Ctrl+Shift+D), zapis do PDF, zrzut widocznej części i całej strony.
- 0.8.0-beta, porządek i profile: osobne profile, strona jako aplikacja, własne wyszukiwarki ze skrótami, czyszczenie wybranych danych
  z wybranego czasu, domyślna przeglądarka, menedżer zadań (Shift+Esc).
- 0.9.0-beta, rozszerzenia Chrome (Manifest V3): ze sklepu, z pliku i z folderu; sprawdzanie podpisu, lista uprawnień przed dodaniem,
  przyciski na pasku z okienkami, menu, opcje, aktualizacje. Sprawdzone z Dark Reader, SponsorBlock i Vimium;
  uBlock Origin Lite też startuje, ale bez blokowania połączeń.
  Czego nie ma: Manifest V2, motywy, blokowanie połączeń przez rozszerzenia (robi to Tarcza), łączność z programami na komputerze
  (np. 1Password, KeePassXC), panel boczny, dostęp do ciasteczek, zakładek, historii i pobranych, skróty klawiszowe rozszerzeń.
- 0.9.1-beta, optymalizacja (pomiary w sesji testowej bez karty graficznej, 12 zapisanych kart, 0.6.8 → 0.9.0): start 2,5–2,8 s → 1,8–2,0 s,
  pamięć ok. 685 → 474 MB, 16 → 5 procesów. Pierwszy start nowego profilu lub aplikacji 3,6–5,3 s → 1,7 s (gotowy Widevine z profilu
  domyślnego). Trzy rozszerzenia kosztują ok. 60 ms startu i 100 MB. Sprawdzone i zostawione: skrypt w ramkach stron (poniżej 1 ms na ramkę),
  pasek narzędzi (8 ms na odświeżenie przy 73 kartach), praca w tle (ok. 0,1% procesora).
- 0.9.2-beta, czytanie na głos (Piper, na komputerze użytkownika): artykuł, zwykła strona albo zaznaczenie; odtwarzacz na pasku, zaznaczanie
  czytanego zdania, akapit w przód i w tył, szybkość, wybór głosu; polski, angielski, hiszpański, francuski, włoski, ukraiński.
  Niemieckiego nie ma: jego głos uczono z symbolami, których ta wersja Pipera nie zna. Następca (piper1-gpl) wymaga Pythona.
- 0.9.3-beta, kopia profilu: ustawienia mówią, gdzie naprawdę jest najnowsza kopia; przycisk „Połącz z iCloud”, wysłanie od razu po połączeniu,
  sprawdzenie, że plik jest w iCloud Drive.
- 0.9.4, strona „Kopia zapasowa” (savanna://backup): ten komputer, iCloud Drive i Google Drive (przez rclone, bez zakładania projektu),
  wybór folderu, ponowne wysyłanie, powiadomienie o nieudanej kopii, ochrona kopii z innego komputera, przywracanie z każdego miejsca.
  „iPhone i Safari” to teraz „Przenoszenie z Safari”. Do zrobienia: własna rejestracja Savanny w Google, gdy rclone wyłączy swoją
  (`CLIENT` w src/gdrive.js).
- 0.9.5: okno zapisu (obraz, link, „Pytaj, gdzie zapisać”, PDF i zrzut strony) otwiera się w folderze ostatniego zapisu, także po ponownym
  uruchomieniu; okno prywatne pamięta swój folder tylko do zamknięcia.
- 0.9.6: „Zapisz obraz jako…” i „Zapisz link jako…” pytają o miejsce także wtedy, gdy adres przekierowuje na inny.

## 0.6.x – codzienna wygoda (następne, proponowane)
1. ~~Lista pobranych, okienko przy ☆, pasek stanu linku, „Wycisz inne karty”, ukrywanie elementów, polska lista, banery ciasteczek, phishing~~ (0.6.4).
2. ~~Czytnik (Reader) w stylu Safari; obraz w obrazie dla filmów~~ (0.7.2).

## 0.6.x – dopracowanie haseł
- ~~Generator silnych haseł, ostrzeżenia (słabe, powtórzone, wycieki), kody jednorazowe TOTP~~ (0.6.4).
- Bezpośredni import z Firefoksa (bez pliku CSV), jeśli nie ma hasła głównego.

## 0.7 – Safari: układ i organizacja
- Układ kart „Kompaktowy” jest od 0.5.7; ewentualnie „Osobny” do wyboru.
- Pasek boczny: zakładki, Lista Czytelnicza, grupy kart. ~~Przegląd kart~~ (0.7.1).
- ~~Grupy kart z kolorami~~ (0.7.1). ~~Profile~~ (0.8.0).
- Strona startowa do ustawienia (kolejność sekcji, tło).

## 0.8 – iPhone i system
- ~~„Wyślij na iPhone'a”: kod QR z adresem bieżącej strony~~ (0.6.4).
- Lista Czytelnicza z zapisem stron offline.
- ~~„Dodaj do Docka”: strona jako osobna aplikacja z własną ikoną~~ (0.8.0).
- Automatyczny import zakładek i haseł z wybranego folderu (np. eksportów z Maca w iCloud Drive).

## Wydanie
- Repozytorium na GitHubie: publiczne od 0.6.0-beta (jgu-linux-apps/linux-savanna-browser; wydania ręcznie: tag `vX.Y.Z` + GitHub Release z .deb, tylko najnowsze wydanie). Do zrobienia: CI.
- Podpisane repozytorium APT (`~/Projekty/jgu-apt`). Aktualizacje w przeglądarce przełączą się na nie.
- Śledzenie wydań castLabs Electron, żeby szybko dostawać poprawki bezpieczeństwa Chromium.

## Synchronizacja „na żywo” z iPhone'em – odłożona (decyzja 2026-11-24: zostaje jak jest)
Możliwe drogi na później:
1. Hasła na żywo przez Bitwarden/Vaultwarden (oficjalne API; na iPhonie autouzupełnianie Bitwardena).
2. Zakładki/historia/karty przez CloudKit – eksperyment, najpierw tylko próba odczytu, ryzyko dla Apple ID
   (odpada przy włączonej Zaawansowanej ochronie danych).
3. „Wyślij na iPhone'a” (kod QR) – bez ryzyka.

## Synchronizacja z iCloud (Safari na iPhonie): decyzja na później
- Zakładki i hasła w iCloud są szyfrowane i Apple nie udostępnia ich innym programom (szczegóły w `FEASIBILITY.md`).
- Jedyna znana droga to eksperymentalna (projekt `icloud-safari-rs`). Wymaga logowania jako „urządzenie Apple”,
  kodu blokady iPhone'a i plików Apple z aplikacji na Androida. Grozi blokadą konta i niezgodnością z regulaminem.
- Do tematu wracamy, gdy pojawi się stabilne rozwiązanie albo za Twoją osobną zgodą, jako eksperyment tylko do odczytu.

## Zasady
- Każda wersja: test w izolowanej sesji na fikcyjnych danych, nowa paczka w `~/Pobrane/apki_claude/linux-savanna-browser/`
  (bez nadpisywania), do zainstalowania z poziomu przeglądarki.
- Twoich prawdziwych haseł nigdy nie odczytuję ani nie importuję. Robisz to sam w przeglądarce.
- Brak commitów i repozytorium, dopóki nie zdecydujesz inaczej.
