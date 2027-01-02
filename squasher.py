import os
import re
import subprocess
import sys

MaxFileBytes = 90 * 1024 * 1024
WarnFileBytes = 40 * 1024 * 1024
TempBranch = "_squash_temp"

# Runs git directly, not through the command prompt, so nothing in a branch, tag or remote name can run as a command
def run(Cmd, Check=True, Capture=False):
    Result = subprocess.run(
        Cmd.split() if isinstance(Cmd, str) else Cmd, encoding="utf-8", errors="replace",
        stdout=subprocess.PIPE if Capture else None,
        stderr=subprocess.PIPE if Capture else None
    )
    if Check and Result.returncode != 0:
        Err = Result.stderr.strip() if Capture else ""
        print(f"Command failed: {Cmd}")
        if Err:
            print(f"   {Err}")
        sys.exit(1)
    return Result

# Everyone can read the address on a published commit, so it carries GitHub's stand-in for the account it is pushed to, never the one set up in git
def private_email(RemoteUrl):
    Account = re.search(r"github\.com[:/]+([A-Za-z0-9-]+)/", RemoteUrl)
    return f"{Account[1] if Account else 'noreply'}@users.noreply.github.com"

def confirm(Prompt):
    Answer = input(f"{Prompt} [yes/N]: ").strip().lower()
    if Answer != "yes":
        print("Aborted.")
        sys.exit(0)

def main():
    RepoResult = run("git rev-parse --show-toplevel", Capture=True, Check=False)
    if RepoResult.returncode != 0:
        print("Not inside a git repository.")
        sys.exit(1)

    RepoRoot = RepoResult.stdout.strip()
    os.chdir(RepoRoot)
    print(f"Repository root: {RepoRoot}")

    RemoteList = run("git remote", Capture=True, Check=False).stdout.strip().splitlines()
    HasRemote = bool(RemoteList)
    RemoteName = RemoteList[0] if HasRemote else None
    if HasRemote:
        print(f"Remote detected: {RemoteName}")
    else:
        print("No remote detected - will only rewrite local history.")

    Branch = run("git rev-parse --abbrev-ref HEAD", Capture=True).stdout.strip()
    if Branch == "HEAD":
        print("You are on a detached HEAD. Check out a branch first.")
        sys.exit(1)
    print(f"Current branch: {Branch}")

    Dirty = run("git status --porcelain", Capture=True).stdout.strip()
    if Dirty:
        print("\nUncommitted / untracked changes (they will be INCLUDED as they are on disk):")
        print(Dirty)

    # Checked before anything is touched: every file the new commit would hold (tracked files that are now ignored are left out of it)
    Listed = set(run("git ls-files -c -o --exclude-standard -z", Capture=True).stdout.split("\0"))
    Listed -= set(run("git ls-files -c -i --exclude-standard -z", Capture=True).stdout.split("\0"))
    Big = [(os.path.getsize(Name), Name) for Name in Listed if Name and os.path.isfile(Name) and os.path.getsize(Name) > MaxFileBytes]
    if Big:
        print("\nThese files are over 90 MB and would break the push. Nothing was changed:")
        for Size, Name in sorted(Big, reverse=True):
            print(f"   {Size / 1024 / 1024:8.0f} MB  {Name}")
        if any(Name == "data/tracks/geometry.json" for _, Name in Big):
            print("geometry.json: run main.py, which splits it into small files, then run this script again.")
        if any(Name != "data/tracks/geometry.json" for _, Name in Big):
            print("Add them to .gitignore (or delete them), then run this script again.")
        sys.exit(1)

    Large = [(os.path.getsize(Name), Name) for Name in Listed if Name and os.path.isfile(Name) and os.path.getsize(Name) > WarnFileBytes]
    if Large:
        print("\nGood to know: these files are on their way to the 100 MB that GitHub refuses (this push is fine):")
        for Size, Name in sorted(Large, reverse=True):
            print(f"   {Size / 1024 / 1024:8.0f} MB  {Name}")

    # The site publishes index.html and assets/ exactly as they are here, so they should come from the latest main.py run
    Inputs = [Name for Name in Listed if Name == "main.py" or Name.startswith(("builder/", "core/", "data/", "web/"))]
    Newest = max((Name for Name in Inputs if os.path.isfile(Name)), key=os.path.getmtime, default=None)
    if not os.path.isfile("index.html"):
        print("\nThere is no index.html to publish. Run main.py first.")
        sys.exit(1)
    if Newest and os.path.getmtime(Newest) > os.path.getmtime("index.html"):
        print(f"\nindex.html is older than {Newest}: the page published would not have your latest changes.")
        print("To include them, answer no, run main.py, check the page, then run this script again.")
        confirm("Publish the older page anyway?")

    print("\n" + "=" * 60)
    print("  WARNING: DESTRUCTIVE OPERATION")
    print("=" * 60)
    print("This script will:")
    print("  1. Take every file as it is on disk now (respecting .gitignore)")
    print("  2. Replace ALL git history with a single 'Initial commit'")
    print("  3. Delete all other local branches and tags")
    print("  4. Permanently delete the old commits from this clone (reflog + gc)")
    if HasRemote:
        print(f"  5. Force-push to '{RemoteName}/{Branch}'")
    print("\nThis CANNOT be undone. All previous commits will be lost.")
    confirm("\nType 'yes' to proceed")

    # leftover from an earlier failed run
    run(f"git branch -D {TempBranch}", Check=False, Capture=True)

    print("\nSquashing history...")
    run(f"git checkout --orphan {TempBranch}")
    # An orphan branch starts with the OLD branch's index. Empty it, so that files that were committed before but are now
    # ignored (e.g. devtools/cache) are not carried into the new commit; then stage the working tree from scratch.
    run("git rm -r -f --cached -q .", Check=False, Capture=True)
    run("git add -A")

    Staged = run("git ls-files -z", Capture=True).stdout.split("\0")
    print(f"   {len([N for N in Staged if N])} files staged.")
    Url = run(["git", "config", "--get", f"remote.{RemoteName}.url"], Capture=True, Check=False).stdout.strip() if HasRemote else ""
    Email = private_email(Url)
    os.environ["GIT_AUTHOR_EMAIL"] = os.environ["GIT_COMMITTER_EMAIL"] = Email
    run(["git", "commit", "-q", "-m", "Initial commit"])
    print(f"   Committed as {Email}, so your own address stays private.")

    run(f"git branch -D {Branch}")
    run(f"git branch -m {Branch}")
    print(f"   History squashed into a single 'Initial commit' on '{Branch}'.")

    Others = [
        B.strip().lstrip("* ").strip()
        for B in run("git branch", Capture=True).stdout.splitlines()
    ]
    Others = [B for B in Others if B and B != Branch]
    for B in Others:
        run(f"git branch -D {B}", Check=False, Capture=True)
        print(f"   Deleted branch: {B}")
    for Tag in run("git tag", Capture=True).stdout.split():
        run(f"git tag -d {Tag}", Check=False, Capture=True)
        print(f"   Deleted tag: {Tag}")

    if HasRemote:
        print(f"\nForce-pushing to {RemoteName}/{Branch}...")
        Push = run(f"git push {RemoteName} {Branch} --force", Capture=True, Check=False)
        if Push.returncode != 0:
            print(f"Push failed:\n{Push.stderr.strip()}")
            print(f"\nYou can try manually: git push {RemoteName} {Branch} --force")
            sys.exit(1)
        print("   Force-push successful.")
        run(f"git branch --set-upstream-to={RemoteName}/{Branch} {Branch}", Check=False, Capture=True)

    # After the push, when nothing here points at the old commits any more. This clone's copy of the published site's branch goes too:
    # it holds every past build (about 1 GB), and nothing here uses it. The site itself is not touched.
    if HasRemote:
        run(f"git update-ref -d refs/remotes/{RemoteName}/gh-pages", Check=False, Capture=True)
    for Ref in run("git for-each-ref --format=%(refname) refs/original", Capture=True, Check=False).stdout.split():          # what an earlier history rewrite set aside: it would keep the old commits alive
        run(f"git update-ref -d {Ref}", Check=False, Capture=True)
    print("\nRemoving the old commits from this clone (frees the disk space)...")
    run("git reflog expire --expire=now --all", Check=False)
    if run("git gc --prune=now", Check=False, Capture=True).returncode != 0:
        print("   Git could not finish the clean-up, so this clone stays larger than it needs to be. The published page is not affected.")

    print("\nDone. Git history has been squashed.")
    print(f"\nCurrent log:\n   {run('git log --oneline', Capture=True).stdout.strip()}")

if __name__ == "__main__":
    main()