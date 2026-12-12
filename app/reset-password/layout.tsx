// Not under (auth): a reset link must open even in a browser where someone is
// still signed in (a shared computer, or an admin's link opened by its owner).
export default function layout({ children }: { children: React.ReactNode }) {
    return (
        <div className="flex items-center justify-center min-h-screen w-full pt-10">
            {children}
        </div>
    );
}
