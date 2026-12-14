<?php

/*
 * Builds documents, merges and signings with the PHP package and writes the requests they make
 * (`R`, `M`, `G`), their headers and the length and SHA-256 of each data block, to requests.json,
 * with the timestamp requests of a few digests as hexadecimal. `document.test.ts`,
 * `merge.test.ts` and `signature.test.ts` compare them with the requests the same calls make in
 * Node. The cases there and here must stay alike, name by name.
 *
 * Regenerate after a change to `Document::request()`, `Merge::request()`, `Sign::request()` or
 * `Signature::header()` in PHP, from the root of the repository:
 *
 *     php node/test/fixtures/requests.php
 *
 * It needs PHP 8.3 or later and nothing installed: it loads the package's classes from
 * php/fagus/src itself.
 */

declare(strict_types=1);

use Fagus\Certification;
use Fagus\Conformance;
use Fagus\Document;
use Fagus\InvoiceProfile;
use Fagus\Merge;
use Fagus\PageLayout;
use Fagus\PageMode;
use Fagus\Permission;
use Fagus\Relationship;
use Fagus\Sign;
use Fagus\Signature;
use Fagus\Zoom;

spl_autoload_register(static function (string $class): void {
    if (str_starts_with($class, 'Fagus\\')) {
        $path = __DIR__.'/../../../php/fagus/src/'.str_replace('\\', '/', substr($class, 6)).'.php';
        if (is_file($path)) {
            require $path;
        }
    }
});

// Bytes that are no UTF-8, with the line ends and the end of file that text mode would change.
$binary = "\x00\xFF\xFE\r\n\x1A%PDF";
$resolver = static fn (string $url): ?string => null;
$many = static fn (array $urls): array => [];
// The test key of tests/signing, and a signer, a timestamper and a revocation callback that are
// never called.
$pkcs12 = __DIR__.'/../../../tests/signing/rsa.p12';
$pem = (string) file_get_contents(__DIR__.'/../../../tests/signing/rsa.pem');
$signer = static fn (string $digest, string $algorithm): string => '';
$timestamper = static fn (string $digest): string => '';
$revocation = static fn (mixed $request): array => [];

$cases = [
    'html' => Document::html('<p>x</p>'),
    'xhtml with directories' => Document::xhtml('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Größe</p></body></html>')
        ->baseDirectory('/app/resources/pdf/invoices')
        ->root('/app/resources/pdf'),
    'stylesheets and resources' => Document::html('<link rel=stylesheet href=a.css><img src=logo.png>')
        ->stylesheet('p { color: red }')
        ->resource('logo.png', $binary)
        ->stylesheet('h1 { color: blue }', 'app.css')
        ->resource('42', 'a number as URL')
        ->resource('a.css', 'p { margin: 0 }')
        ->resource('logo.png', 'replaced, in its place'),
    'resolver' => Document::html('<img src=a.png>')->resolver($resolver),
    'resolveMany' => Document::html('<img src=a.png>')->resolveMany($many),
    'resolveMany then resolver' => Document::html('<img src=a.png>')->resolveMany($many)->resolver($resolver),
    'options' => Document::html('<p>x</p>')
        ->pdfA('3B')
        ->tagged(false)
        ->accessible()
        ->forms()
        ->imageQuality(80)
        ->reportLayout()
        ->strict(),
    'options turned off again' => Document::html('<p>x</p>')
        ->pdfA(Conformance::PdfA2u)
        ->accessible()
        ->accessible(false)
        ->forms()
        ->forms(false)
        ->imageQuality(30)
        ->imageQuality(null)
        ->reportLayout()
        ->reportLayout(false),
    'attachments' => Document::html('<p>x</p>')
        ->attach('daten.bin', $binary)
        ->attach('notiz.txt', 'Danke!', 'text/plain', Relationship::Supplement, 'Eine Notiz')
        ->attach('leer.csv', '', 'text/csv', Relationship::Data, ''),
    'factur-x' => Document::html('<p>Rechnung</p>')
        ->facturX('<rsm:CrossIndustryInvoice/>', InvoiceProfile::XRechnung, '3.0', 'XRechnung Invoice'),
    'factur-x from the XML' => Document::html('<p>Rechnung</p>')->pdfA('3a')->facturX('<x/>'),
    'encryption' => Document::html('<p>x</p>')->encrypt('user', 'owner', [Permission::Print, 'COPY']),
    'encryption by the owner, reading only' => Document::html('<p>x</p>')->encrypt(ownerPassword: 'owner', permissions: []),
    'encryption with an empty user password' => Document::html('<p>x</p>')->encrypt('', 'owner'),
    'initial view' => Document::html('<p>x</p>')
        ->initialView(PageMode::Outlines, PageLayout::TwoColumnRight, Zoom::FitWidth, 2, fitWindow: true),
    'initial view with a zoom in percent' => Document::html('<p>x</p>')->initialView(zoom: 150.5, centerWindow: true),
    'initial view left to the viewer again' => Document::html('<p>x</p>')->initialView(page: 3)->initialView(),
    'created' => Document::html('<p>x</p>')
        ->created(new DateTimeImmutable('2026-11-02 13:00:00.750', new DateTimeZone('Europe/Berlin'))),
    'everything' => Document::html('<!doctype html><html lang="de"><title>Alles</title><p>Grüße</p>')
        ->baseDirectory('/srv/pdf')
        ->stylesheet('p { color: red }', 'one.css')
        ->resource('a.png', 'A')
        ->attach('a.txt', 'first attachment')
        ->facturX('<x/>', InvoiceProfile::Basic)
        ->resource('b.png', 'B')
        ->stylesheet('p { color: blue }', 'two.css')
        ->attach('b.txt', 'second attachment', 'text/plain', Relationship::Source)
        ->resolver($resolver)
        ->pdfA('3u')
        ->imageQuality(100)
        ->reportLayout()
        ->initialView(PageMode::Attachments, zoom: 100)
        ->created(new DateTimeImmutable('2026-01-31T23:59:59-05:00')),
    'signed with a PKCS#12 file' => Document::html('<p>x</p><div id=signature>Signiert</div>')
        ->sign(Signature::fromPkcs12($pkcs12, 'fagus-test-only')
            ->name('Rechnungsstelle')
            ->reason('Rechnung')
            ->location('Berlin')
            ->contactInfo('rechnung@example.com')
            ->time(new DateTimeImmutable('2026-11-20 10:00:00.500', new DateTimeZone('Europe/Berlin')))
            ->certify(Certification::FillForms)
            ->visibleAt(1, 0, 0, 10, 10)
            ->visibleOn('signature')),
    'signed by a signer, encrypted, long-term' => Document::html('<p>x</p>')
        ->encrypt('user')
        ->stylesheet('p { color: red }')
        ->sign(Signature::withSigner([$pem, $binary], $signer)
            ->timestamp($timestamper)
            ->revocation($revocation)
            ->archiveTimestamp()
            ->visibleOn('signature')
            ->visibleAt(2, 10.5, 20, 100, 40.25)
            ->reason('Gehaltsabrechnung'))
        ->resource('a.png', 'A'),
];

$merges = [
    'every page of each' => Merge::of(['%PDF-A', '%PDF-B']),
    'pages, a PDF twice, metadata' => Merge::of(['A', 'B', 'A'])
        ->add('B', '2-')
        ->add($binary, 3)
        ->add('A', ' 1 - 3 , 5, 8- ')
        ->title('Sammeldruck')
        ->author('Buchhaltung', 'Fagus')
        ->language('de-DE')
        ->created(new DateTimeImmutable('2026-11-27T13:00:00.250+01:00'))
        ->keepLinks()
        ->keepTags(),
    'turned off again' => Merge::of(['A'])
        ->title('T')
        ->title(null)
        ->language('de')
        ->language(null)
        ->author('A')
        ->author()
        ->keepLinks()
        ->keepLinks(false)
        ->keepTags()
        ->keepTags(false),
];

$signs = [
    'with PKCS#12 data, visible' => Sign::of('%PDF-1.7 signed', Signature::fromPkcs12Data($binary, 'geheim')->visibleAt(1, 380, 760, 180, 50)),
    'with a signer and a password' => Sign::of('%PDF-', Signature::withSigner([$pem], $signer)->timestamp($timestamper)->reason('Rechnung'))
        ->password('öffnen'),
    'with an empty password' => Sign::of('%PDF-', Signature::fromPkcs12($pkcs12, 'fagus-test-only'))->password('ändern')->password(''),
    'with a password forgotten' => Sign::of('%PDF-', Signature::fromPkcs12($pkcs12, 'fagus-test-only'))->password('ändern')->password(null),
];

$digest = static fn (array $request): array => [
    'header' => $request[0],
    'blobs' => array_map(static fn (string $blob): array => ['length' => strlen($blob), 'sha256' => hash('sha256', $blob)], $request[1]),
];
$requests = ['documents' => [], 'merges' => [], 'signs' => [], 'timestampRequests' => []];
foreach ($cases as $name => $document) {
    $requests['documents'][$name] = $digest($document->request(1));
}
foreach ($merges as $name => $merge) {
    $requests['merges'][$name] = $digest($merge->request(1));
}
foreach ($signs as $name => $sign) {
    $requests['signs'][$name] = $digest($sign->request(1));
}
foreach (['zeros' => str_repeat("\x00", 32), 'sevens' => str_repeat("\x07", 32), 'counting' => implode(array_map(chr(...), range(0, 31))), 'ones' => str_repeat("\xFF", 32)] as $name => $bytes) {
    $requests['timestampRequests'][$name] = ['digest' => bin2hex($bytes), 'request' => bin2hex(Signature::timestampRequest($bytes))];
}

$json = json_encode($requests, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
file_put_contents(__DIR__.'/requests.json', $json."\n");
