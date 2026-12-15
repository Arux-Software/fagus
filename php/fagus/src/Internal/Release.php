<?php

declare(strict_types=1);

namespace Fagus\Internal;

/**
 * The release of the fagus binary that this package works with. `tools/pin-binaries.php` writes
 * this file when the binaries of a release are built.
 *
 * @internal
 */
final class Release
{
    /** The version of the binary. */
    public const string VERSION = '1.5.1';

    /** The GitHub repository whose releases hold the binaries. */
    public const string REPOSITORY = 'nforst/fagus';

    /**
     * The SHA-256 of the binary for each target. Empty in a development version, which has no
     * built binaries.
     *
     * @var array<string, string>
     */
    public const array BINARIES = [
        'aarch64-apple-darwin' => 'e7d1680b03d834343b1811b7ae8eae65f3fff026737b5175c71f88706844040c',
        'aarch64-unknown-linux-gnu' => '55f1def56806f5d95f2c72ef1067128ef4e9fb0e0bfd2b579f5e730ec42bc763',
        'aarch64-unknown-linux-musl' => '053142c370ada09d04254e5ea436d14ca552130ac1919d1f2358a6c2480a6a9b',
        'x86_64-apple-darwin' => '0a2eeaf6dcf9cb23de5690d6aeb3fe7cc677d751b4205dc6981b87d77f80fcab',
        'x86_64-pc-windows-msvc' => 'f4e20fc2f54acdf9d30a1c97e90ff9bc2552ebca4cc1c88b0b63251afa437ae5',
        'x86_64-unknown-freebsd' => '5b1d8a81ae32415e196362059d26b7fb1bb1da8a3ecca1fae0f990bf6139a1d9',
        'x86_64-unknown-linux-gnu' => '712d221eecca767c142141bdeb798a681a9cce028a6561df605ff18c6f7df896',
        'x86_64-unknown-linux-musl' => 'cc6d340086f45ad13d7b1f2d6a1dbce5aa8d73ea8b2537a50cef400373a87f01',
    ];
}
