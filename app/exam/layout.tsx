import { ProtectedRoute } from "@/components/protection/authentication";
import { ExamGuard } from "./exam-guard";

export default function layout({ children }: { children: React.ReactNode }) {
    return (
        <ProtectedRoute>
            <ExamGuard>
                {children}
            </ExamGuard>
        </ProtectedRoute>
    );
}
