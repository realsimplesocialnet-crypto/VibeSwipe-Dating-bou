import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { getDiscoverProfiles, useGetDiscoverProfiles, useGetMyProfile, type Profile } from "@workspace/api-client-react";
import { ArrowLeft, ChevronRight, LoaderCircle } from "lucide-react";
import { useLocation } from "wouter";
import { VerifiedBadge } from "@/components/verified-badge";
import { FetchError } from "@/components/fetch-status";
import { QuietSpinner } from "@/components/ui/quiet-spinner";

const profileMediaUrl = (ref?: string | null) => ref
  ? ref.startsWith("http")
    ? ref
    : ref.startsWith("media:")
      ? `/api/vibeswipe/media/${encodeURIComponent(ref.slice(6))}`
      : ref.startsWith("demo:")
        ? ""
        : `/api/storage${ref.startsWith("/") ? ref : `/${ref}`}`
  : "";

const SEARCH_PAGE_SIZE = 50;

export function MemberSearchPage() {
  const [location, setLocation] = useLocation();
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(query.trim().replace(/\s+/g, " "));
  const myProfile = useGetMyProfile();
  const isSearching = debouncedQuery.length >= 1;
  const suggestions = useGetDiscoverProfiles<Profile[]>({}, {
    query: {
      enabled: !isSearching,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  });
  const searchResults = useInfiniteQuery({
    queryKey: ["/api/vibeswipe/discover", "member-search", debouncedQuery],
    queryFn: ({ pageParam, signal }) =>
      getDiscoverProfiles({ q: debouncedQuery, offset: pageParam }, { signal }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) =>
      lastPage.length === SEARCH_PAGE_SIZE ? pages.length * SEARCH_PAGE_SIZE : undefined,
    enabled: isSearching,
    staleTime: 30_000,
  });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim().replace(/\s+/g, " "));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [query]);

  function updateQuery(value: string) {
    setQuery(value);
    const next = value ? `/search?q=${encodeURIComponent(value)}` : "/search";
    if (location !== next) setLocation(next, { replace: true });
  }

  function openProfile(profile: Profile) {
    const returnTo = `/search?q=${encodeURIComponent(query)}`;
    setLocation(`/profile/${encodeURIComponent(profile.id)}?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const profiles = isSearching
    ? searchResults.data?.pages.flat() ?? []
    : suggestions.data ?? [];
  const isLoading = isSearching ? searchResults.isLoading : suggestions.isLoading;
  const isError = isSearching ? searchResults.isError : suggestions.isError;
  const isSearchingForSelf = Boolean(
    isSearching
    &&
    myProfile.data?.name
    && myProfile.data.name.toLocaleLowerCase().includes(debouncedQuery.toLocaleLowerCase()),
  );
  return (
    <main className="page-in mx-auto min-h-[100dvh] w-full max-w-[760px] px-4 pb-10 pt-3 text-foreground sm:px-6">
      <header className="mb-2 flex items-center gap-3">
        <button
          type="button"
          onClick={() => setLocation("/discover")}
          aria-label="Back to Discover"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-card text-foreground"
        >
          <ArrowLeft size={20} />
        </button>
        <h1 className="brand text-2xl font-bold tracking-[-.04em]">Search</h1>
      </header>

      <label className="relative block">
        <input
          type="search"
          value={query}
          onChange={(event) => updateQuery(event.target.value)}
          placeholder="Search members"
          aria-label="Search members"
          autoComplete="off"
          maxLength={100}
          className="field h-12 rounded-2xl"
        />
      </label>

      {isLoading && profiles.length === 0 && (
        <div className="flex justify-center py-8"><QuietSpinner /></div>
      )}
      {isError && profiles.length === 0 && (
        <FetchError text="Search couldn’t load. Check your connection and try again." onRetry={() => void (isSearching ? searchResults.refetch() : suggestions.refetch())} />
      )}
      {!isLoading && !isError && profiles.length === 0 && (
        <div className="py-8 text-center">
          <p className="text-sm text-muted-foreground">
            {isSearchingForSelf
              ? "Your own profile isn’t shown in member search."
              : isSearching ? "No members found" : "No people to show right now"}
          </p>
          {isSearching && !isSearchingForSelf && (
            <button type="button" onClick={() => updateQuery("")} data-testid="button-widen-search" className="mt-4 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground">Widen search</button>
          )}
        </div>
      )}
      {profiles.length > 0 && (
        <ul aria-label={isSearching ? "Search results" : "People"} className="mt-4 space-y-2">
          {profiles.map((profile) => {
            const imageUrl = profileMediaUrl(profile.photos[0]);
            const place = [profile.city?.trim(), profile.country?.trim()].filter(Boolean).join(", ");
            return (
              <li key={profile.id}>
                <button
                  type="button"
                  onClick={() => openProfile(profile)}
                  aria-label={`View ${profile.name}'s profile`}
                  className="flex w-full items-center gap-3 rounded-2xl bg-card px-3 py-3 text-left transition-colors hover:bg-secondary"
                >
                  <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent text-lg font-bold text-primary">
                    {imageUrl
                      ? <img src={imageUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                      : profile.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center text-[15px] font-bold text-foreground">
                      <span className="truncate">{profile.name}</span>
                      {profile.isVerified && <VerifiedBadge verified className="ml-1.5 shrink-0" />}
                    </span>
                    {place && <span className="mt-1 block truncate text-sm text-muted-foreground">{place}</span>}
                  </span>
                  <ChevronRight size={19} className="shrink-0 text-muted-foreground" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {isSearching && searchResults.hasNextPage && (
        <button
          type="button"
          onClick={() => void searchResults.fetchNextPage()}
          disabled={searchResults.isFetchingNextPage}
          className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-card px-4 text-sm font-semibold text-primary disabled:opacity-60"
          data-testid="button-load-more-members"
        >
          {searchResults.isFetchingNextPage ? <QuietSpinner size={18} /> : "Load more people"}
        </button>
      )}
    </main>
  );
}
