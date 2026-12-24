/**
 * The rules the host applies to what a component passes it, for a component's own tests and fake
 * hosts: each `…Problem` returns why the host would refuse a value, or `null` when it accepts it.
 */
export {
  emailVisible,
  jobNameProblem,
  MAX_NOTIFICATION_BODY,
  MAX_NOTIFICATION_TITLE,
  MAX_REALTIME_BYTES,
  MAX_SECRET_BYTES,
  MAX_USER_SEARCH_QUERY,
  MAX_USER_SEARCH_RESULTS,
  type NotificationFields,
  notificationProblem,
  realtimeDataProblem,
  secretNameProblem,
  secretValueProblem,
  seesAllEmails,
  topicProblem,
  trailActionProblem,
  userMatches,
  userSearchProblem,
} from "@audit/domain/components/host-rules"
