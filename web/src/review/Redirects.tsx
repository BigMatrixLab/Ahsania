import { Navigate, useLocation, useParams } from "react-router";
import { useRecord } from "../api/hooks";
import { Notice } from "../ui/Notice";
import { ListSkeleton } from "../ui/Skeleton";
import { patientLink } from "./group";

/** Older links to one record open its patient with that record selected. */
export function RecordRedirect() {
  const { id = "" } = useParams();
  const record = useRecord(id);
  if (record.isPending) return <ListSkeleton />;
  if (record.isError) return <Notice tone="error">{record.error.message}</Notice>;
  return <Navigate to={patientLink(record.data.reg_no, record.data)} replace />;
}

export function ReviewRedirect() {
  const { regNo = "" } = useParams();
  const { search } = useLocation();
  return <Navigate to={`${patientLink(regNo)}${search}`} replace />;
}
