import Inbox from "lucide-solid/icons/inbox"
import Plus from "lucide-solid/icons/plus"
import Puzzle from "lucide-solid/icons/puzzle"
import { createSignal, For, Show } from "solid-js"
import { Avatar, AvatarGroup } from "../../src/avatar.tsx"
import { Badge, StatusDot } from "../../src/badge.tsx"
import { Banner } from "../../src/banner.tsx"
import { Button, LinkButton } from "../../src/button.tsx"
import { LayerCard } from "../../src/card.tsx"
import { EmptyState, ErrorState } from "../../src/empty.tsx"
import { Kbd } from "../../src/kbd.tsx"
import { MetricGroup, MetricTile, Sparkline } from "../../src/metric.tsx"
import { Skeleton, SkeletonText } from "../../src/skeleton.tsx"
import { people } from "../data.ts"
import { GalleryPage, Specimen, State } from "../specimen.tsx"

export const Feedback = () => {
  const [announcement, setAnnouncement] = createSignal(true)
  return (
    <GalleryPage
      title="Feedback"
      description="Banners, badges, status, avatars, metrics, skeletons, and empty and error states."
    >
      <Specimen title="Banner" columns={1}>
        <Show
          when={announcement()}
          fallback={
            <Button onClick={() => setAnnouncement(true)}>Show the announcement again</Button>
          }
        >
          <Banner
            title="Components are here"
            action={
              <LinkButton href="#/navigation" variant="ghost" size="sm">
                See what changed
              </LinkButton>
            }
            onDismiss={() => setAnnouncement(false)}
          >
            Calendar, Graph and the Assistant are now components you can turn on in the store.
          </Banner>
        </Show>
        <Banner tone="success">Backups ran at 03:00 and were verified.</Banner>
        <Banner tone="warning" title="Storage is 92 % full">
          Uploads stop at 100 %. Remove old files or raise the limit in Admin, Storage.
        </Banner>
        <Banner
          tone="danger"
          title="Email delivery is failing"
          action={<Button size="sm">Check settings</Button>}
        >
          The SMTP server refused the last 14 messages: authentication failed.
        </Banner>
      </Specimen>
      <Specimen title="Badges and status">
        <State label="Tones">
          <Badge>Draft</Badge>
          <Badge tone="info">In review</Badge>
          <Badge tone="success">Done</Badge>
          <Badge tone="warning">Due soon</Badge>
          <Badge tone="danger">Overdue</Badge>
        </State>
        <State label="With a dot, dashed">
          <Badge tone="success" dot>
            Running
          </Badge>
          <Badge tone="danger" dot>
            Failed
          </Badge>
          <Badge dashed>Beta</Badge>
          <Badge dashed>New</Badge>
        </State>
        <State label="Status dots, labelled" stack>
          <StatusDot tone="success" label="Operational" showLabel />
          <StatusDot tone="warning" label="Degraded" showLabel pulse />
          <StatusDot tone="danger" label="Down" showLabel />
          <StatusDot tone="neutral" label="Paused" showLabel />
        </State>
      </Specimen>
      <Specimen title="Avatars and keys">
        <State label="Sizes, picture fallback">
          <Avatar name="Ana Ribeiro" size="xs" />
          <Avatar name="Bruno Carvalho" size="sm" />
          <Avatar name="Chen Wei" />
          <Avatar name="Elif Şahin" size="lg" />
        </State>
        <State label="Group with overflow">
          <AvatarGroup people={people} max={4} />
        </State>
        <State label="Keys">
          <Kbd keys={["⌘", "K"]} label="Command K" />
          <Kbd keys={["G", "S"]} />
          <Kbd keys={["Esc"]} />
        </State>
      </Specimen>
      <LayerCard title="Metrics, last 7 days" href="#/object" hrefLabel="Open usage" flush>
        <MetricGroup>
          <MetricTile
            label="Tasks closed"
            value="128"
            delta={{ text: "12%", direction: "up", good: true }}
            series={[12, 18, 15, 22, 19, 25, 28]}
            seriesLabel="Rising from 12 to 28 a day"
          />
          <MetricTile
            label="Median cycle time"
            value="2.4"
            unit="days"
            delta={{ text: "0.3 days", direction: "down", good: true }}
            series={[3.1, 2.9, 3.0, 2.7, 2.6, 2.5, 2.4]}
            seriesLabel="Falling from 3.1 to 2.4 days"
          />
          <MetricTile
            label="Open bugs"
            value="17"
            delta={{ text: "4", direction: "up", good: false }}
            series={[11, 12, 12, 14, 13, 15, 17]}
            seriesLabel="Rising from 11 to 17"
          />
          <MetricTile
            label="Storage"
            value="41.2"
            unit="GB"
            series={[38, 38.5, 39.1, 39.8, 40.2, 40.9, 41.2]}
            seriesLabel="Growing slowly to 41.2 GB"
          />
        </MetricGroup>
      </LayerCard>
      <Specimen title="Sparkline series">
        <For each={[1, 2, 3, 4, 5] as const}>
          {(series) => (
            <State label={`Series ${series}`} stack>
              <Sparkline
                series={series}
                points={[4, 6, 5, 8, 7, 9, 12, 10, 13].map((value) => value + series)}
                label={`Series ${series} trend`}
                class="h-10 w-full"
              />
            </State>
          )}
        </For>
      </Specimen>
      <Specimen title="Skeletons" note="Shaped like what loads; a spinner only inside buttons">
        <State label="Text" stack>
          <SkeletonText lines={3} />
        </State>
        <State label="List row">
          <Skeleton round class="size-8" />
          <span class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-3 w-2/5" />
            <Skeleton class="h-3 w-4/5" />
          </span>
        </State>
        <State label="Metric" stack>
          <Skeleton class="h-3 w-24" />
          <Skeleton class="mt-2 h-8 w-32" />
        </State>
      </Specimen>
      <Specimen title="Empty and error states" columns={2}>
        <State label="Base, with actions" stack>
          <EmptyState
            icon={Inbox}
            title="You are all caught up"
            description="Mentions, assignments and replies to your threads show up here."
          />
        </State>
        <State label="With a command" stack>
          <EmptyState
            icon={Puzzle}
            title="No components installed"
            description="Add one from the store, or from the server with the CLI."
            command="audit components add calendar"
            actions={
              <Button variant="primary" icon={Plus}>
                Open the store
              </Button>
            }
          />
        </State>
        <State label="Small" stack>
          <EmptyState
            size="sm"
            title="No files yet"
            description="Drop files on the task to attach them."
          />
        </State>
        <State label="Error" stack>
          <ErrorState
            title="Members could not be loaded"
            description="The server did not answer in time."
            onRetry={() => {}}
          />
        </State>
      </Specimen>
    </GalleryPage>
  )
}
