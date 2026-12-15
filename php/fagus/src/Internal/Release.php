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
    public const string VERSION = '1.5.0';

    /** The GitHub repository whose releases hold the binaries. */
    public const string REPOSITORY = 'nforst/fagus';

    /**
     * The SHA-256 of the binary for each target. Empty in a development version, which has no
     * built binaries.
     *
     * @var array<string, string>
     */
    public const array BINARIES = [
        'aarch64-apple-darwin' => 'fa70c5a82a5791abb2952cee00c481bb6a295fe9b108bbdb388fb8b34dc0a2fa',
        'aarch64-unknown-linux-gnu' => '3cf8ad9714bf765ed8e225102c4be7493848398673aa4505e58e0b353ea0ed19',
        'aarch64-unknown-linux-musl' => '895cef42821c7cf15dd7ba572de1d693ac3895288cedbb7b88eb3cb0574f6fa7',
        'x86_64-apple-darwin' => '6154a8b930a770456a2c5969a2cb326f77a42a37c9fea71fadc2d4a77d250db8',
        'x86_64-pc-windows-msvc' => 'ec083ee088debca1557f6a28910cac481d673a8354ea497715967b5b902700d7',
        'x86_64-unknown-freebsd' => 'caa0dacdc93ce30f88cfd85e665778e939c77a8554b473c38ab8e4da12fc5b07',
        'x86_64-unknown-linux-gnu' => '2e5e3454187e5b7405c78321ea2bae72baa268c21083fe14e06d1165a349ef7e',
        'x86_64-unknown-linux-musl' => '32cf9f5eb8fbc46369798575da9bbe803e28e565d7749f1d1b3ec85c620ceb91',
    ];
}
