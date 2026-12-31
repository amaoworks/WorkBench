#!/bin/sh

# Call from the repository root with an isolated staging directory.
package_linux() (
    directory=$1
    archive=$2
    chmod 0755 "$directory/workbench"
    cp README.md LICENSE.md "$directory/"
    mkdir -p "$directory/web/public"
    cp web/public/*.txt "$directory/web/public/"
    cp -R doc deploy "$directory/"
    tar -czf "$archive" --exclude=compose.build.yaml -C "$(dirname "$directory")" "$(basename "$directory")"
)

package_deployment() (
    archive=$1
    staging=$2
    tag=$3
    sed "s/^WORKBENCH_VERSION=.*/WORKBENCH_VERSION=$tag/" .env.example > "$staging/.env.example"
    if [ -n "${4:-}" ]; then
        printf 'WORKBENCH_IMAGE=%s\n' "$4" >> "$staging/.env.example"
    fi
    tar -czf "$archive" --exclude=compose.build.yaml compose.yaml compose.app.yaml deploy \
        doc README.md LICENSE.md web/public/*.txt -C "$staging" .env.example
)
