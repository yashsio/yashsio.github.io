{
  description = "Portfolio";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      lib = nixpkgs.lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      # `nix develop`
      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShellNoCC {
          name = "portfolio-dev";

          packages = [
            pkgs.nodejs      # scripts/build.mjs · scripts/new.mjs · watch mode
            pkgs.python3     # python3 -m http.server 8000
            pkgs.git
            pkgs.html-tidy   # tidy -q -e index.html resume.html
            # pkgs.nerd-fonts.iosevka  # optional; site embeds subset WOFF2
          ];

          shellHook = ''
            printf '\n  sharp portfolio devshell\n'
            printf '  post:  node scripts/new.mjs blogs "Title"\n'
            printf '  build: node scripts/build.mjs\n'
            printf '  serve: nix run .#serve   (or: node scripts/build.mjs --watch)\n'
            printf '  check: tidy -q -e index.html resume.html\n\n'
          '';
        };
      });

      apps = forAllSystems (pkgs: {
        serve = {
          type = "app";
          meta = {
            description = "Serve the portfolio over HTTP on a sharp local port";
          };
          program =
            let
              serve = pkgs.writeShellApplication {
                name = "serve-portfolio";
                runtimeInputs = [
                  pkgs.nodejs
                  pkgs.python3
                ];
                text = ''
                  if [ ! -f scripts/build.mjs ]; then
                    echo "run this from the portfolio repo root" >&2
                    exit 1
                  fi

                  # Watch content/blogs + content/docs and regenerate panes.
                  node scripts/build.mjs --watch &
                  build_pid=$!
                  trap 'kill "$build_pid" 2>/dev/null || true' EXIT INT TERM

                  python3 -m http.server "''${1:-8000}"
                '';
              };
            in
            "${serve}/bin/serve-portfolio";
        };
      });
 
      packages = forAllSystems (pkgs: {
        default = pkgs.runCommandLocal "portfolio-site" {
          nativeBuildInputs = [ pkgs.nodejs ];
        } ''
          # Renders content/blogs + content/docs panes and copies the static
          # site into $out. Ordering is newest-first; add `date:` frontmatter
          # for deterministic ordering (store mtimes are not meaningful).
          node ${self}/scripts/build.mjs --out "$out"
        '';
      });
    };
}
