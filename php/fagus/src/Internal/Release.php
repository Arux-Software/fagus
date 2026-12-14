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
    public const string VERSION = '1.4.1';

    /** The GitHub repository whose releases hold the binaries. */
    public const string REPOSITORY = 'nforst/fagus';

    /**
     * The SHA-256 of the binary for each target. Empty in a development version, which has no
     * built binaries.
     *
     * @var array<string, string>
     */
    public const array BINARIES = [
        'aarch64-apple-darwin' => '16eca2f4dfd5d9c300555f91d8fb497eaeeac87a95318928561c6b935eec6418',
        'aarch64-unknown-linux-gnu' => '341fe2e782cd9b5f543f290cebd956e96675ab736980fa7046fbc9bc7ddb09df',
        'aarch64-unknown-linux-musl' => '613879126e8908bc8e53a0b6b55e21eec62def8918e0c43f909b639816dcb953',
        'x86_64-apple-darwin' => 'e4265a1ac3b6f94340db522a834ee0b09dd000cff86928922a0a3c91e5865184',
        'x86_64-pc-windows-msvc' => '710a76fc13ab25b78ce8de5e7d9420c5c4e7326f567abb378b967836681cda7c',
        'x86_64-unknown-freebsd' => 'eef2b3fbff00c8f220a182730e7b01b5af372a11f04c34c0fe1ba5c5e1d69316',
        'x86_64-unknown-linux-gnu' => 'b1c1bc01c5f26d75eb28c20094917f734119a7c50cdc2f61252f0db4c65073de',
        'x86_64-unknown-linux-musl' => '3a2b3eece6e64058d0926c9a2d7eb9d5b6e78323c46b919318b3588dc52e457c',
    ];
}
