{
  description = "Development environment for wa-markov-bot";

  inputs = {
    nixpkgs.url = "https://channels.nixos.org/nixpkgs-unstable/nixexprs.tar.zst";
  };

  outputs =
    { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
    in
    {
      devShells.${system}.default = pkgs.mkShell {
        packages = with pkgs; [
          nodejs
          chromium
          jq
          fd
          ripgrep
          git
        ];
        shellHook = ''
          export PUPPETEER_EXECUTABLE_PATH="${pkgs.chromium}/bin/chromium"
          export PUPPETEER_SKIP_DOWNLOAD=true
        '';
      };
    };
}
