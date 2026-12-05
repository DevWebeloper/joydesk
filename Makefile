# SPDX-License-Identifier: GPL-2.0-or-later
#
#   make pack       build the zip for extensions.gnome.org in build/
#   make test       run every test (a test that exits 77 is skipped, not failed)
#   make install    install for your user only (same as ./install.sh)
#   make uninstall  remove what install.sh put there (same as ./uninstall.sh)

SHELL := /bin/bash
UUID := $(shell sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' extension/metadata.json)
SCHEMA_XML := $(notdir $(wildcard extension/schemas/*.gschema.xml))
# gnome-extensions pack already includes extension.js, prefs.js, metadata.json
# and stylesheet.css. Everything else at the top level (files and whole
# folders such as prefs/) must be named. The schema and locale folders are
# handled by --schema and --podir.
EXTRA := $(foreach f,$(notdir $(wildcard extension/*)),\
    $(if $(filter extension.js prefs.js stylesheet.css metadata.json schemas locale,$(f)),,--extra-source=$(f)))
PODIR := $(if $(wildcard po),--podir=../po,)

.PHONY: pack test install uninstall

pack:
	@command -v gnome-extensions >/dev/null || { echo "make pack needs gnome-extensions (package gnome-shell)"; exit 1; }
	@test -n "$(UUID)" || { echo "no uuid in extension/metadata.json"; exit 1; }
	rm -rf build && mkdir build
	gnome-extensions pack extension -f -o build $(EXTRA) $(PODIR) \
	    $(foreach s,$(SCHEMA_XML),--schema=schemas/$(s))
	@echo "built: build/$(UUID).shell-extension.zip"

# The schema is compiled by install.sh into a temporary folder, so the test
# needs nothing from you but the tools. gjs, node and a nested shell are used.
test:
	@fail=0; \
	for t in "gjs -m tests/pads-test.js" "gjs -m tests/pad-client-test.js" "tests/prefs-test.sh" \
	         "tests/install-test.sh" "tests/run.sh"; do \
	    echo "== $$t"; $$t; rc=$$?; \
	    if [ $$rc = 77 ]; then echo "SKIPPED: $$t"; \
	    elif [ $$rc != 0 ]; then echo "FAILED ($$rc): $$t"; fail=1; fi; \
	done; \
	exit $$fail

install:
	./install.sh

uninstall:
	./uninstall.sh
